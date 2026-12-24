import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { type Page, expect } from '@playwright/test';
import { registryUpstream } from '../../../../tools/registry/src/registry-mode.ts';
import { STEP_URL, UNPACK, serveSteps } from '../zlib-scenario.ts';
import { archive, cli, manifest, withRegistry } from './oracle.ts';

const inspect = readFileSync(new URL('./inspect.cjs', import.meta.url), 'utf8');
export const serve = readFileSync(new URL('./serve.cjs', import.meta.url), 'utf8');

export function npmRecordings(source = archive) {
  const bytes = brotliDecompressSync(readFileSync(source));
  let offset = bytes.indexOf(10) + 1;
  const index: [string, number][] = JSON.parse(bytes.toString('utf8', 0, offset));
  const responses = new Map<string, Buffer>();
  for (const [key, size] of index) {
    responses.set(key, bytes.subarray(offset, offset + size));
    offset += size;
  }
  expect(offset).toEqual(bytes.length);
  return responses;
}

export async function blockExternalRequests(page: Page) {
  const external: string[] = [];
  await page.context().route(
    (url) => /^https?:$/.test(url.protocol) && !['localhost', '127.0.0.1'].includes(url.hostname),
    (route) => {
      external.push(route.request().url());
      return route.abort();
    },
  );
  return external;
}

export async function setup(page: Page, dir: string, inspection = inspect) {
  const files = new Map<string, Buffer>();
  const exec: string[] = [];
  const root = join(dir, 'package');
  for (const path of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    const stat = statSync(join(root, path));
    if (!stat.isFile()) continue;
    files.set(path, readFileSync(join(root, path)));
    if (stat.mode & 0o111) exec.push(path);
  }
  await serveSteps(page, () => new Map([['npm', { files }]]));
  return {
    origin: new URL(registryUpstream({})).origin,
    project: { manifest, serve, inspect: inspection },
    url: `${STEP_URL}npm`,
    unpack: `${UNPACK}
for(const file of ${JSON.stringify(exec)}) fs.chmodSync(path.join(dir,file),0o755);
fs.mkdirSync('app');
fs.writeFileSync('app/package.json',${JSON.stringify(manifest)});
fs.writeFileSync('app/serve.cjs',${JSON.stringify(serve)});
fs.writeFileSync('inspect.cjs',${JSON.stringify(inspection)});
`,
  };
}

export interface Output {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}
interface Install {
  command: Output;
  inspect: Output;
}
interface Result {
  install: Install;
  serve: Output;
  ci?: Install;
}

// Captured from the pinned npm CLI. Its npm-pick-manifest selects 12.2.3 on Node
// 24.16.0 but 11.21.3 on rifty's v24.0.0 (ADR-0345). npm 12 needs ^24.15.0 on 24.
const notice = `npm notice
npm notice New major version of npm available! 11.21.3 -> 12.2.3
npm notice Changelog: https://github.com/npm/cli/releases/tag/v12.2.3
npm notice To update run: npm install -g npm@12.2.3
npm notice
`;
const duration = (s: string) => s.replace(/ in \d+(?:\.\d+)?(?:ms|s|m)\n/, ' in <time>\n');

export async function expressTable(
  page: Page,
  host: 'workbench' | 'workbench-ci' | 'sdk',
  run: (input: Awaited<ReturnType<typeof setup>> & { lockfile?: string }) => Promise<Result>,
  /** How the guest runs `node serve.cjs`: Node's answer from the same. */
  serveOn: 'pipes' | 'terminal' = 'pipes',
) {
  const responses = npmRecordings();
  const hits: { command: string; key: string }[] = [];
  const audits: { command: string; encoding: string | undefined; chunks: Buffer[] }[] = [];
  function requests() {
    // Arborist prefetches transitive manifests concurrently. Cache races depend on
    // os.availableParallelism() and response order. Count all other requests.
    const prefetch = new Set<string>();
    const counted: string[] = [];
    for (const { command, key } of hits) {
      if (
        command === 'install' &&
        key.startsWith('GET ') &&
        !key.endsWith('.tgz') &&
        key !== 'GET /express' &&
        key !== 'GET /npm'
      )
        prefetch.add(key);
      else counted.push(`${command} ${key}`);
    }
    const bodies = audits.map(({ command, encoding, chunks }) => ({
      command,
      encoding,
      body: JSON.parse(gunzipSync(Buffer.concat(chunks)).toString()),
    }));
    return { prefetch, counted: counted.sort(), bodies };
  }
  await withRegistry(
    (req, res) => {
      const key = `${req.method} ${req.url}`;
      const command = String(req.headers['npm-command']);
      hits.push({ command, key });
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        audits.push({ command, encoding: req.headers['content-encoding'], chunks });
        req.on('data', (chunk) => chunks.push(chunk));
      }
      req.resume();
      const body = responses.get(key);
      if (!body) return res.writeHead(404).end();
      res.setHeader(
        'content-type',
        key.endsWith('.tgz') ? 'application/octet-stream' : 'application/json',
      );
      res.setHeader('content-length', body.length);
      req.on('end', () => res.end(body));
    },
    async (dir, origin, node, terminal) => {
      writeFileSync(join(dir, 'app/serve.cjs'), serve);
      writeFileSync(join(dir, 'inspect.cjs'), inspect);
      const input = await setup(page, dir);
      const oracle = async (args: string[]) => {
        const command = await node([cli, ...args]);
        const tree = await node(['../inspect.cjs']);
        expect(tree.stderr).toBe('');
        return { command, tree: JSON.parse(tree.stdout) };
      };
      // A separate persistent project starts with real lock bytes and a cold cache.
      const replay = host === 'workbench-ci';
      let lockfile: string | undefined;
      if (replay) {
        await node([cli, 'install', 'express']);
        input.project.manifest = readFileSync(join(dir, 'app/package.json'), 'utf8');
        lockfile = readFileSync(join(dir, 'app/package-lock.json'), 'utf8');
        writeFileSync(join(dir, 'app/node_modules/stale'), 'stale');
        hits.length = 0;
        audits.length = 0;
      }
      const install = await oracle(
        replay ? ['ci', '--cache', join(dir, 'cold')] : ['install', 'express'],
      );
      const answer = await (serveOn === 'terminal' ? terminal : node)(['serve.cjs']);
      expect(answer).toMatchObject({
        stdout:
          serveOn === 'terminal' ? '\x1b[33m200\x1b[39m hello express\n' : '200 hello express\n',
        stderr: '',
      });
      // A no-op cannot pass as ci. Both projects start it with this extra file.
      if (host === 'sdk') writeFileSync(join(dir, 'app/node_modules/stale'), 'stale');
      const ci = host === 'sdk' ? await oracle(['ci']) : undefined;
      const expectedRequests = requests();
      const expectedKeys = [...responses.keys()].filter(
        (key) => !replay || key.endsWith('.tgz') || key.startsWith('POST ') || key === 'GET /npm',
      );
      expect(new Set(hits.map(({ key }) => key))).toEqual(new Set(expectedKeys));
      hits.length = 0;
      audits.length = 0;
      await page.context().route('**/npm-registry/**', (route) => {
        const { pathname, search } = new URL(route.request().url());
        return route.continue({ url: origin + pathname.slice('/npm-registry'.length) + search });
      });
      const external = await blockExternalRequests(page);
      const actual = await run({ ...input, lockfile });
      expect(external).toEqual([]);
      expect(await page.evaluate(() => crossOriginIsolated)).toBe(host !== 'sdk');
      function compare(guest: Install, expected: typeof install, allowedStderr: string[]) {
        expect(guest.command.exitCode, guest.command.stderr).toBe(0);
        expect(duration(guest.command.stdout)).toEqual(duration(expected.command.stdout));
        // npm's cli/entry.js starts the update check but never awaits it.
        expect(allowedStderr).toContain(expected.command.stderr);
        expect(guest.command.stderr).toBe('');
        expect(guest.inspect.exitCode, guest.inspect.stderr).toBe(0);
        expect(guest.inspect.stderr).toBe('');
        expect(JSON.parse(guest.inspect.stdout)).toEqual(expected.tree);
      }
      compare(actual.install, install, ['', notice]);
      expect(actual.serve).toMatchObject({
        exitCode: 0,
        stdout: answer.stdout,
        stderr: answer.stderr,
      });
      if (ci) {
        if (!actual.ci) throw Error('missing npm ci outcome');
        compare(actual.ci, ci, ['']);
      }
      expect(requests()).toEqual(expectedRequests);
    },
  );
}
