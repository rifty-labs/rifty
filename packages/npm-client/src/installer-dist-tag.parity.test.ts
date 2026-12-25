import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { makePackageTarball } from './_test-fixtures/tar-builder.ts';
import { type InstallOptions, install } from './installer.ts';
import { RegistryClient } from './registry.ts';
import { computeIntegrity } from './tarball-cache.ts';

// Specs that name a dist-tag, against npm 11.21.3: the version, the lock's
// text, and what a lock keeps once the tag has moved.
const exec = promisify(execFile);
const vendored = new URL(
  '../../../tools/node-parity-runner/fixtures/npm/vendor/npm-11.21.3.tgz',
  import.meta.url,
);
const versions = ['1.0.0', '2.0.0', '3.0.0'];
const tarballs = new Map<string, Uint8Array>();
const requests: string[] = [];
let next = '2.0.0';
let origin = '';
let server: Server;
let work: string;

beforeAll(async () => {
  for (const version of versions)
    tarballs.set(version, await makePackageTarball('tagged', version));
  const integrity = new Map<string, string>();
  for (const [version, bytes] of tarballs) integrity.set(version, await computeIntegrity(bytes));
  server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://registry.invalid');
    requests.push(pathname);
    const tarball = tarballs.get(/^\/tagged\/-\/tagged-(.+)\.tgz$/.exec(pathname)?.[1] ?? '');
    if (tarball) return void response.end(tarball);
    response.setHeader('content-type', 'application/json');
    if (pathname !== '/tagged') return void response.writeHead(404).end('{}');
    const manifests = versions.map((version) => {
      const dist = {
        tarball: `${origin}/tagged/-/tagged-${version}.tgz`,
        integrity: integrity.get(version),
      };
      return [version, { name: 'tagged', version, dist }];
    });
    const tags = { latest: '1.0.0', next };
    response.end(
      JSON.stringify({
        name: 'tagged',
        'dist-tags': tags,
        versions: Object.fromEntries(manifests),
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No registry address');
  origin = `http://127.0.0.1:${address.port}`;
  work = await mkdtemp(join(tmpdir(), 'rifty-dist-tag-parity-'));
  await exec('tar', ['-xzf', fileURLToPath(vendored), '-C', work]);
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(work, { recursive: true, force: true });
});
beforeEach(() => {
  next = '2.0.0';
});

type Outcome = { ok: boolean; output: string; lock?: string; version?: string };
const packageJson = (fields: object) =>
  `${JSON.stringify({ name: 'root', version: '1.0.0', ...fields }, null, 2)}\n`;
const orAbsent = (read: Promise<string>) => read.catch(() => undefined);
const versionOf = (text: string | undefined) =>
  text && (JSON.parse(text) as { version: string }).version;

let projects = 0;
/** One project on both sides: npm on the disk, rifty on a Memory VFS. */
async function project(fields: object, at = 'tagged') {
  const cwd = join(work, String(projects++));
  await mkdir(cwd);
  const vfs = new MemoryVfs();
  await vfs.mkdir('/project', { recursive: true });
  await writeFile(join(cwd, 'package.json'), packageJson(fields));
  await vfs.writeFile('/project/package.json', packageJson(fields));
  const installed = `node_modules/${at}/package.json`;
  return {
    async npm(...args: string[]): Promise<Outcome> {
      const flags = ['--ignore-scripts', '--no-audit', '--no-fund', '--fetch-retries=0'];
      const ran = await exec(
        process.execPath,
        [
          join(work, 'package/bin/npm-cli.js'),
          'install',
          ...args,
          ...flags,
          `--registry=${origin}`,
          `--cache=${join(cwd, '.cache')}`,
        ],
        { cwd, timeout: 30_000 },
      ).then(
        ({ stdout }) => ({ ok: true, output: stdout }),
        (error: { stderr: string }) => ({ ok: false, output: error.stderr }),
      );
      const lock = await orAbsent(readFile(join(cwd, 'package-lock.json'), 'utf8'));
      return {
        ...ran,
        lock,
        version: versionOf(await orAbsent(readFile(join(cwd, installed), 'utf8'))),
      };
    },
    async rifty(options: Partial<InstallOptions> = {}): Promise<Outcome> {
      const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
      const ran = await install({ vfs, cwd: '/project', registry, ...options }).then(
        () => ({ ok: true, output: '' }),
        (error: unknown) => ({ ok: false, output: String(error) }),
      );
      const lock = await orAbsent(vfs.readFileText('/project/package-lock.json'));
      return {
        ...ran,
        lock,
        version: versionOf(await orAbsent(vfs.readFileText(`/project/${installed}`))),
      };
    },
  };
}
const same = ({ ok, lock, version }: Outcome) => ({ ok, lock, version });
const metadataRequests = () => requests.filter((path) => !path.endsWith('.tgz'));

it.each([
  ['a dependency', { dependencies: { tagged: 'next' } }, 'tagged'],
  ['a dev dependency', { devDependencies: { tagged: 'next' } }, 'tagged'],
  ['an alias', { dependencies: { other: 'npm:tagged@next' } }, 'other'],
] as const)(
  '%s takes the tagged version and keeps it once the tag moves',
  async (_, fields, at) => {
    const { npm, rifty } = await project(fields, at);
    const node = await npm();
    expect(node).toMatchObject({ ok: true, version: '2.0.0' });
    expect(same(await rifty())).toEqual(same(node));

    next = '3.0.0';
    requests.length = 0;
    expect(same(await npm())).toEqual(same(node));
    expect(metadataRequests()).toEqual([]);
    expect(same(await rifty())).toEqual(same(node));
    expect(metadataRequests()).toEqual([]);
  },
);

it('naming the package again follows the moved tag', async () => {
  const { npm, rifty } = await project({ dependencies: { tagged: 'next' } });
  await npm();
  await rifty();
  next = '3.0.0';
  const node = await npm('tagged@next', '--save-exact=false');
  const ours = await rifty({ updateNames: ['tagged'] });
  expect(node.version).toBe('3.0.0');
  expect(ours.version).toBe('3.0.0');
});

it('a tag nobody has fails before a write; an optional dependency is left out', async () => {
  const required = await project({ dependencies: { tagged: 'canary' } });
  const node = await required.npm();
  const ours = await required.rifty();
  expect(same(node)).toEqual({ ok: false, lock: undefined, version: undefined });
  expect(same(ours)).toEqual(same(node));
  for (const { output } of [node, ours])
    expect(output).toContain('No matching version found for tagged@canary');

  const optional = await project({ optionalDependencies: { tagged: 'canary' } });
  const left = await optional.npm();
  expect(left).toMatchObject({ ok: true, version: undefined });
  expect(same(await optional.rifty())).toEqual(same(left));
});
