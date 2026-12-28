/**
 * Records Node's `dist` for the goal's scenario on the bench's project (`tools/perf/no-coi-build/
 * project`): real npm (`npm ci`, empty cache) installs its lock from the vendored registry rifty's
 * snapshot is made from (`vendoredRegistry`, on a local port), real Node runs `vite build`. The lock's
 * optional packages for this machine (rollup's and esbuild's natives: Node runs them, rifty never
 * downloads them) are not vendored: fetched from the upstream (`.npmrc`), the lock's SRI checked, and
 * named in the record. Writes `frontend-build-bench-node-dist.json`; the spec refuses a record whose
 * inputs differ.
 *   node --import tsx tests/no-coi/fixtures/frontend-build-bench-node-dist.mts
 */
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { registryUpstream } from '../../../tools/registry/src/registry-mode.ts';
import { benchFiles, benchInputs, projects } from './frontend-build-project.ts';
import { vendoredRegistry } from './frontend-build-snapshot.ts';

const project = projects['no-coi-build'];
type LockEntry = { version: string; resolved?: string; integrity?: string; optional?: boolean };
const optional = new Map<string, string>();
for (const entry of Object.values(
  (JSON.parse(project.lockText) as { packages: Record<string, LockEntry> }).packages,
)) {
  if (entry.optional && entry.resolved && entry.integrity)
    optional.set(new URL(entry.resolved).pathname, entry.integrity);
}
const upstream = registryUpstream(process.env);
const fetchedUpstream: string[] = [];

const server = createServer();
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const address = server.address();
if (address === null || typeof address === 'string') throw new Error('no TCP port');
const origin = `http://127.0.0.1:${address.port}`;
const answer = await vendoredRegistry(project, origin);
server.on('request', async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url ?? '/', origin).pathname);
    let reply = answer(path);
    const integrity = optional.get(path);
    if (reply.status === 404 && integrity !== undefined) {
      const body = Buffer.from(await (await fetch(new URL(path.slice(1), upstream))).arrayBuffer());
      if (`sha512-${createHash('sha512').update(body).digest('base64')}` !== integrity)
        throw new Error(`${path}: integrity`);
      fetchedUpstream.push(path);
      reply = new Response(body);
    }
    response.writeHead(reply.status, Object.fromEntries(reply.headers));
    response.end(Buffer.from(await reply.arrayBuffer()));
  } catch (error) {
    response.writeHead(500).end(String(error));
  }
});

const dir = mkdtempSync(join(tmpdir(), 'rifty-frontend-build-bench-node-'));
try {
  for (const [path, base64] of Object.entries(benchFiles)) {
    mkdirSync(dirname(join(dir, 'app', path)), { recursive: true });
    writeFileSync(join(dir, 'app', path), Buffer.from(base64, 'base64'));
  }
  const cwd = join(dir, 'app');
  // Async: the registry answers from this process.
  const run = (cmd: string, args: string[]) => promisify(execFile)(cmd, args, { cwd });
  await run('npm', [
    'ci',
    '--no-audit',
    '--no-fund',
    '--registry',
    `${origin}/`,
    '--cache',
    join(dir, 'cache'),
  ]);
  await run(process.execPath, ['node_modules/vite/bin/vite.js', 'build']);
  const dist: Record<string, string> = {};
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    )) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else
        dist[relative(join(cwd, 'dist'), path).replaceAll('\\', '/')] =
          readFileSync(path).toString('base64');
    }
  };
  walk(join(cwd, 'dist'));
  const version = (name: string) =>
    JSON.parse(readFileSync(join(cwd, 'node_modules', name, 'package.json'), 'utf8')).version;
  const record = {
    recorded: {
      node: process.version,
      npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim(),
      platform: `${process.platform}-${process.arch}`,
      vite: version('vite'),
      rollup: version('rollup'),
      esbuild: version('esbuild'),
      fetchedUpstream: fetchedUpstream.sort(),
    },
    inputs: benchInputs(),
    dist,
  };
  writeFileSync(
    fileURLToPath(new URL('./frontend-build-bench-node-dist.json', import.meta.url)),
    `${JSON.stringify(record, null, 2)}\n`,
  );
  console.log(JSON.stringify(record.recorded), Object.keys(dist));
} finally {
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
