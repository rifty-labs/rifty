import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from './_test-fixtures/tar-builder.ts';
import { type InstallOptions, install } from './installer.ts';
import { RegistryClient } from './registry.ts';
import { computeIntegrity } from './tarball-cache.ts';

// A `cpu` list with an entry that is no string, against npm 11.21.3. npm-install-checks `checkList`
// calls `entry.charAt` on each entry it reaches: a required package from the registry fails the
// install on both sides; Arborist leaves an optional one out, the lock keeping the field.
const exec = promisify(execFile);
const vendored = new URL(
  '../../../tools/node-parity-runner/fixtures/npm/vendor/npm-11.21.3.tgz',
  import.meta.url,
);
const packages = new Map<string, { manifest: object; tarball: Uint8Array; integrity: string }>();
let origin = '';
let server: Server;
let work: string;

beforeAll(async () => {
  server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://registry.invalid');
    const tarball = /^\/([^/]+)\/-\/.+\.tgz$/.exec(pathname);
    const published = packages.get(tarball?.[1] ?? pathname.slice(1));
    if (!published) return void response.writeHead(404).end('{}');
    if (tarball) return void response.end(published.tarball);
    const { manifest, integrity } = published;
    const name = pathname.slice(1);
    const dist = { tarball: `${origin}/${name}/-/${name}-1.0.0.tgz`, integrity };
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        name,
        'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': { ...manifest, dist } },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No registry address');
  origin = `http://127.0.0.1:${address.port}`;
  work = await mkdtemp(join(tmpdir(), 'rifty-malformed-cpu-parity-'));
  await exec('tar', ['-xzf', fileURLToPath(vendored), '-C', work]);
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(work, { recursive: true, force: true });
});

async function publish(manifest: { name: string } & Record<string, unknown>) {
  const body = new TextEncoder().encode(JSON.stringify({ version: '1.0.0', ...manifest }));
  const header = buildHeader('package/package.json', body.length);
  const tarball = await gzip(concat(header, padToBlock(body), TAR_TRAILER));
  const integrity = await computeIntegrity(tarball);
  packages.set(manifest.name, { manifest: { version: '1.0.0', ...manifest }, tarball, integrity });
}

type Outcome = { ok: boolean; output: string; lock?: string; placed: boolean };
const orAbsent = (read: Promise<string>) => read.catch(() => undefined);

let projects = 0;
/** A package with this `cpu`, under `place` of the root or (`deep`) of a package between; npm on the disk, rifty on a Memory VFS. */
async function project(
  cpu: unknown,
  place: 'dependencies' | 'optionalDependencies' | 'peerDependencies',
  deep: boolean,
) {
  const id = projects++;
  const p = `cpu-${id}`;
  await publish({ name: p, cpu });
  const direct = deep ? `via-${id}` : p;
  if (deep) await publish({ name: direct, [place]: { [p]: '1.0.0' } });
  const root = `${JSON.stringify(
    { name: 'root', version: '1.0.0', [deep ? 'dependencies' : place]: { [direct]: '1.0.0' } },
    null,
    2,
  )}\n`;
  const paths = [`node_modules/${p}`, `node_modules/${direct}/node_modules/${p}`];
  return {
    async npm(command: 'install' | 'ci', lock?: string, ...flags: string[]): Promise<Outcome> {
      const source = lock === undefined ? 'registry' : 'lock';
      const cwd = join(work, [id, command, source, ...flags].join('-'));
      await mkdir(cwd);
      await writeFile(join(cwd, 'package.json'), root);
      if (lock !== undefined) await writeFile(join(cwd, 'package-lock.json'), lock);
      const ran = await exec(
        process.execPath,
        [
          join(work, 'package/bin/npm-cli.js'),
          command,
          ...flags,
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          '--fetch-retries=0',
          `--registry=${origin}`,
          `--cache=${join(work, '.cache')}`,
          `--globalconfig=${join(work, 'no-npmrc')}`,
        ],
        // No npm setting of the machine: neither `npm_config_*` nor the user's `.npmrc`.
        { cwd, timeout: 30_000, env: { PATH: process.env.PATH, HOME: work } },
      ).then(
        ({ stdout }) => ({ ok: true, output: stdout }),
        (error: { stderr: string }) => ({ ok: false, output: error.stderr }),
      );
      const found = await Promise.all(
        paths.map((at) => orAbsent(readFile(join(cwd, at, 'package.json'), 'utf8'))),
      );
      return {
        ...ran,
        lock: await orAbsent(readFile(join(cwd, 'package-lock.json'), 'utf8')),
        placed: found.some((text) => text !== undefined),
      };
    },
    async rifty(lock?: string, options: Partial<InstallOptions> = {}): Promise<Outcome> {
      const vfs = new MemoryVfs();
      await vfs.mkdir('/project', { recursive: true });
      await vfs.writeFile('/project/package.json', root);
      if (lock !== undefined) await vfs.writeFile('/project/package-lock.json', lock);
      const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
      const ran = await install({ vfs, cwd: '/project', registry, ...options }).then(
        () => ({ ok: true, output: '' }),
        (error: unknown) => ({ ok: false, output: String(error), error }),
      );
      const found = await Promise.all(paths.map((at) => vfs.exists(`/project/${at}/package.json`)));
      return {
        ...ran,
        lock: await orAbsent(vfs.readFileText('/project/package-lock.json')),
        placed: found.includes(true),
      };
    },
  };
}
const same = ({ ok, lock, placed }: Outcome) => ({ ok, lock, placed });

const CPUS = [[1], ['x64', 1], [['x64']], [null], [1, '!x64']];
const cases = CPUS.flatMap((cpu) =>
  [false, true].map(
    (deep) => [JSON.stringify(cpu), deep ? 'transitive' : 'direct', cpu, deep] as const,
  ),
);

it.each(cases)(
  'optional `cpu: %s` (%s) is left out as npm leaves it: registry, npm lock, ci',
  async (_, __, cpu, deep) => {
    const { npm, rifty } = await project(cpu, 'optionalDependencies', deep);
    const node = await npm('install');
    expect(node).toMatchObject({ ok: true, placed: false });
    expect(JSON.stringify(JSON.parse(node.lock ?? '{}'))).toContain(`"cpu":${JSON.stringify(cpu)}`);
    expect(same(await rifty())).toEqual(same(node));

    const lock = node.lock;
    expect(same(await rifty(lock))).toEqual(same(await npm('install', lock)));
    expect(same(await rifty(lock, { frozenLockfile: true }))).toEqual(same(await npm('ci', lock)));
  },
);

it.each([false, true])(
  'a required `cpu: [1]` fails the install on both sides (transitive: %s)',
  async (deep) => {
    const { npm, rifty } = await project([1], 'dependencies', deep);
    const node = await npm('install');
    const ours = await rifty();
    expect(same(node)).toEqual({ ok: false, lock: undefined, placed: false });
    expect(same(ours)).toEqual(same(node));
    for (const { output } of [node, ours]) expect(output).toContain('charAt is not a function');
  },
);

// Declared divergence: under `--force` npm asks no platform and installs it; rifty refuses a package
// from the registry whose non-empty `cpu` list has neither a WebAssembly target nor a `!` entry, as
// native (ADR-0051).
it.each([[1], [null], ['x64', 1], [1, 'x64'], [['!x64']]].map((cpu) => [JSON.stringify(cpu), cpu]))(
  'a required `cpu: %s` under --force: npm installs it, rifty refuses it as native',
  async (_, cpu) => {
    const { npm, rifty } = await project(cpu, 'dependencies', false);
    expect(await npm('install', undefined, '--force')).toMatchObject({ ok: true, placed: true });
    const ours = await rifty(undefined, { npmOptions: { force: true } });
    expect(ours).toMatchObject({ ok: false, lock: undefined, placed: false });
    expect((ours as Outcome & { error: { code?: unknown } }).error.code).toBe('ENATIVEUNSUPPORTED');
  },
);

// A `!` entry admits the package (`native-gate-cpu-negation-and-wasm-divergence`), as a WebAssembly
// target does, on either side of the non-string one.
const ADMITTED = [1, null].flatMap((odd) =>
  ['!x64', '!wasm32', 'wasm32'].flatMap((entry) => [
    [odd, entry],
    [entry, odd],
  ]),
);
const WAYS = [
  ['direct', 'dependencies', false],
  ['transitive', 'dependencies', true],
  ['peer', 'peerDependencies', true],
] as const;
const admitted = ADMITTED.flatMap((cpu) =>
  WAYS.map(([way, place, deep]) => [JSON.stringify(cpu), way, cpu, place, deep] as const),
);

it.each(admitted)(
  'a required `cpu: %s` (%s) is installed under --force as npm installs it, and refused without',
  async (_, __, cpu, place, deep) => {
    const { npm, rifty } = await project(cpu, place, deep);
    const forced = await npm('install', undefined, '--force');
    expect(forced).toMatchObject({ ok: true, placed: true });
    expect(same(await rifty(undefined, { npmOptions: { force: true } }))).toEqual(same(forced));

    const node = await npm('install');
    expect(same(node)).toEqual({ ok: false, lock: undefined, placed: false });
    expect(same(await rifty())).toEqual(same(node));
  },
);
