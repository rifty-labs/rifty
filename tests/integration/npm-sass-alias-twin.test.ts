/**
 * `"sass": "npm:sass-embedded@…"` where `sass-embedded` is in the tree too: the twin of `sass-embedded` is not placed,
 * npm takes the alias for it (backlog npm-client/sass-alias-over-twin-name). rifty's `npm install` / `npm ci` refuse by
 * name, as they did before with a raw TypeError: exit 1, the lock as it was, nothing installed; `--silent` prints it, as
 * every refusal of rifty's. Refused the same: another package of that version under the name `sass`, `esbuild-wasm` →
 * `npm:esbuild@…`. A refusal the recipe had before comes first (`lightningcss-wasm`). An alias of
 * another version leaves the twin its place. npm 11.21.3 writes the lock rifty starts from. Metadata has the real shape
 * of sass-embedded 1.100.0: two optional fallback packages that depend on `sass`; tarballs are generated.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RegistryClient } from '@riftydev/npm-client';
import { Shell } from '@riftydev/shell';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makePackageTarball } from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { createTestNpmPackageAcquisitionAuthority } from '../../packages/workbench/src/glue/npm-shell-command.test-fixture.ts';
import { createNpmShellCommand } from '../../packages/workbench/src/glue/npm-shell-command.ts';
import lightningcss from '../../tools/shadow-registry/src/fixtures/lightningcss-wasm-1.32.0-registry.json';
import sass from '../../tools/shadow-registry/src/fixtures/sass-1.100.0-registry.json';
import { cli, withRegistry } from '../browser-unit/fixtures/npm-express/oracle.ts';

type Fields = Record<string, unknown>;
const SASS = { dependencies: sass.dependencies, optionalDependencies: sass.optionalDependencies };
const EMBEDDED = ['1.100.0', '1.99.0'];
const each = (fields: (version: string) => Fields) =>
  Object.fromEntries(EMBEDDED.map((version) => [version, fields(version)]));
const ALIAS = 'npm:sass-embedded@1.100.0';
const REGISTRY: Record<string, Record<string, Fields>> = {
  chokidar: { '5.0.0': {} },
  immutable: { '5.1.5': {} },
  'source-map-js': { '1.2.1': {} },
  '@parcel/watcher': { '2.4.1': {} },
  'sass-embedded': {
    ...each((version) => ({
      dependencies: { immutable: '^5.1.5' },
      optionalDependencies: {
        'sass-embedded-all-unknown': version,
        'sass-embedded-linux-x64': version,
        'sass-embedded-unknown-all': version,
      },
    })),
    // Before the fallback packages: nothing in npm's tree asks for the twin.
    '1.75.0': { dependencies: { immutable: '^5.1.5' } },
  },
  'sass-embedded-all-unknown': each((version) => ({
    cpu: ['!arm', '!arm64', '!riscv64', '!x64'],
    dependencies: { sass: version },
  })),
  'sass-embedded-unknown-all': each((version) => ({
    os: ['!android', '!darwin', '!linux', '!win32'],
    dependencies: { sass: version },
  })),
  'sass-embedded-linux-x64': each(() => ({ os: ['linux'], cpu: ['x64'] })),
  sass: { ...each(() => SASS), '1.75.0': SASS },
  'sass-fork': { '1.100.0': SASS },
  esbuild: { '0.28.0': {} },
  'esbuild-wasm': { '0.28.0': {} },
  lightningcss: { '1.32.0': {} },
  // What lightningcss-wasm depends on and bundles, without its node entry.
  'lightningcss-fork': {
    '1.32.0': {
      dependencies: lightningcss.dependencies,
      bundleDependencies: lightningcss.bundleDependencies,
    },
  },
  'asks-sass': { '1.0.0': { dependencies: { sass: '^1.99.0' } } },
  'asks-sass-embedded': { '1.0.0': { dependencies: { 'sass-embedded': '1.100.0' } } },
  'has-both': { '1.0.0': { dependencies: { sass: ALIAS, 'sass-embedded': '1.100.0' } } },
};

const SE = { 'sass-embedded': '1.100.0' };
const refusal = (of: string, twin: string, holder: string, version: string, above = '') =>
  `npm: install failed: Not implemented: npm-client.twin-name-taken (${of}@${version} runs on ${twin}@${version}; ${above}node_modules/${twin} is ${holder}@${version} under the name ${twin})`;
const REFUSED = refusal('sass-embedded', 'sass', 'sass-embedded', '1.100.0');
/** Of its dependencies, then of its tarball. */
const LIGHTNINGCSS =
  'npm: install failed: Not implemented: lightningcss.acquisition (shadow recipe rifty.shadow-substitution.lightningcss.wasm.v1 registry dependency projection drifted)';
const NODE_ENTRY =
  "npm: install failed: Not implemented: lightningcss.node-entry (lightningcss-fork@1.32.0 has no node entry the lightningcss facade can import and require (exports['.'].node in its package.json))";
/** What `node_modules/sass` is, and the twin below `sass-embedded`, where it has its own. */
interface Installed {
  readonly sass: string;
  readonly nested: string | undefined;
}
const ANOTHER: Installed = { sass: 'sass-embedded@1.100.0', nested: 'sass@1.75.0' };
/** Where the alias sits; what a fresh install and the commands over npm's lock end with: the refusal, or the packages. */
const FORMS: readonly Readonly<{
  id: string;
  manifest: Fields;
  fresh: string | Installed;
  over: string | Installed;
}>[] = [
  {
    id: 'overrides (F12)',
    manifest: { devDependencies: SE, overrides: { sass: ALIAS } },
    fresh: { sass: 'sass@1.100.0', nested: undefined },
    over: REFUSED,
  },
  {
    id: 'overrides, a package npm places before sass-embedded asks for sass',
    manifest: { dependencies: { ...SE, 'asks-sass': '1.0.0' }, overrides: { sass: ALIAS } },
    fresh: REFUSED,
    over: REFUSED,
  },
  {
    id: 'dependencies beside sass-embedded (F12d)',
    manifest: { dependencies: { ...SE, sass: ALIAS } },
    fresh: REFUSED,
    over: REFUSED,
  },
  {
    id: 'dependencies, sass-embedded from a dependency (F12g)',
    manifest: { dependencies: { sass: ALIAS, 'asks-sass-embedded': '1.0.0' } },
    fresh: REFUSED,
    over: REFUSED,
  },
  {
    id: 'under the fallback packages (F12c)',
    manifest: {
      devDependencies: SE,
      overrides: {
        'sass-embedded': {
          'sass-embedded-all-unknown': { sass: ALIAS },
          'sass-embedded-unknown-all': { sass: ALIAS },
        },
      },
    },
    fresh: REFUSED,
    over: REFUSED,
  },
  {
    id: 'both below a dependency',
    manifest: { dependencies: { sass: '1.99.0', 'sass-embedded': '1.99.0', 'has-both': '1.0.0' } },
    fresh: refusal('sass-embedded', 'sass', 'sass-embedded', '1.100.0', 'node_modules/has-both/'),
    over: refusal('sass-embedded', 'sass', 'sass-embedded', '1.100.0', 'node_modules/has-both/'),
  },
  {
    id: 'another version of sass-embedded',
    manifest: { dependencies: { 'sass-embedded': '1.75.0', sass: ALIAS } },
    fresh: ANOTHER,
    over: ANOTHER,
  },
  {
    id: 'another package under the name sass',
    manifest: { dependencies: { ...SE, sass: 'npm:sass-fork@1.100.0' } },
    fresh: refusal('sass-embedded', 'sass', 'sass-fork', '1.100.0'),
    over: refusal('sass-embedded', 'sass', 'sass-fork', '1.100.0'),
  },
  {
    id: 'esbuild-wasm → esbuild beside esbuild',
    manifest: { dependencies: { esbuild: '0.28.0', 'esbuild-wasm': 'npm:esbuild@0.28.0' } },
    fresh: refusal('esbuild', 'esbuild-wasm', 'esbuild', '0.28.0'),
    over: refusal('esbuild', 'esbuild-wasm', 'esbuild', '0.28.0'),
  },
  {
    id: 'lightningcss-wasm → lightningcss beside lightningcss',
    manifest: {
      dependencies: { lightningcss: '1.32.0', 'lightningcss-wasm': 'npm:lightningcss@1.32.0' },
    },
    fresh: LIGHTNINGCSS,
    over: LIGHTNINGCSS,
  },
  {
    id: 'lightningcss-wasm → a fork without its node entry',
    manifest: {
      dependencies: { lightningcss: '1.32.0', 'lightningcss-wasm': 'npm:lightningcss-fork@1.32.0' },
    },
    fresh: NODE_ENTRY,
    over: NODE_ENTRY,
  },
];

let dir = '';
let origin = '';
let npmRuns: (args: string[]) => Promise<unknown>;
let close = () => {};
let closed: Promise<void> | undefined;
beforeAll(async () => {
  await new Promise<void>((ready, failed) => {
    closed = withRegistry(
      async (request, response) => {
        const path = decodeURIComponent(request.url ?? '/').slice(1);
        const [, of, version] = /^(.+)\/-\/(.+)\.tgz$/.exec(path) ?? [];
        if (of && version) return response.end(await makePackageTarball(of, version));
        const versions = REGISTRY[path];
        if (!versions) return response.writeHead(404).end();
        const list = Object.keys(versions);
        const tarball = (v: string) => `${origin}/${path}/-/${v}.tgz`;
        return response.end(
          JSON.stringify({
            name: path,
            'dist-tags': { latest: list[0] },
            versions: Object.fromEntries(
              list.map((v) => [
                v,
                { name: path, version: v, ...versions[v], dist: { tarball: tarball(v) } },
              ]),
            ),
          }),
        );
      },
      (at, address, node) => {
        [dir, origin, npmRuns] = [at, address, node];
        ready();
        return new Promise((end) => {
          close = end;
        });
      },
    );
    closed.catch(failed);
  });
}, 60_000);
afterAll(async () => {
  close();
  await closed;
});

async function npmLockOf(id: string, manifest: string): Promise<string> {
  const cwd = join(dir, id.replace(/\W+/g, '-'));
  await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, 'package.json'), manifest);
  await npmRuns([cli, 'install', '--package-lock-only', '--no-audit', '--prefix', cwd]);
  return readFile(join(cwd, 'package-lock.json'), 'utf8');
}

/** rifty's own `npm` shell command, as a terminal runs it. */
async function rifty(
  manifest: string,
  lock: string | undefined,
  line: string,
  runtimeTier: 'coi' | 'no-coi',
) {
  const { vfs, fsSync } = createMemoryFs();
  await vfs.mkdir('/app', { recursive: true });
  await vfs.writeFile('/app/package.json', manifest);
  if (lock !== undefined) await vfs.writeFile('/app/package-lock.json', lock);
  const base = {
    vfs,
    registry: new RegistryClient({ baseUrl: origin, maxRetries: 0 }),
    runtimeTier,
  };
  const packages = createTestNpmPackageAcquisitionAuthority(base);
  const shell = new Shell({ cwd: '/app', fileSystem: fsSync });
  shell.registerCommand(
    'npm',
    createNpmShellCommand({ ...base, packageAcquisitionAuthority: packages }),
  );
  try {
    const run = await shell.run(line);
    const read = (path: string) => vfs.readFileText(path).catch(() => undefined);
    const packageAt = async (path: string) => {
      const text = await read(`${path}/package.json`);
      if (text === undefined) return undefined;
      const { name, version } = JSON.parse(text);
      return `${name}@${version}`;
    };
    return {
      exit: run.exitCode,
      said: run.stderr.trim(),
      lock: await read('/app/package-lock.json'),
      sass: await packageAt('/app/node_modules/sass'),
      nested: await packageAt('/app/node_modules/sass-embedded/node_modules/sass'),
      modules: await vfs.exists('/app/node_modules'),
    };
  } finally {
    await packages.quiesce();
  }
}

describe.each(['coi', 'no-coi'] as const)(
  "the alias `sass` → sass-embedded holds the twin's place, %s",
  (tier) => {
    for (const { id, manifest: fields, fresh, over } of FORMS)
      it(id, async () => {
        const manifest = `${JSON.stringify({ name: 'app', version: '1.0.0', ...fields }, null, 2)}\n`;
        const npmLock = await npmLockOf(`${id}-${tier}`, manifest);
        for (const [line, lock, ends] of [
          ['npm install', undefined, fresh],
          ['npm install', npmLock, over],
          ['npm ci', npmLock, over],
          ['npm ci --silent', npmLock, over],
        ] as const) {
          const run = await rifty(manifest, lock, line, tier);
          if (typeof ends === 'string')
            expect({ line, ...run }).toEqual({
              ...{ line, exit: 1, said: ends, lock },
              ...{ sass: undefined, nested: undefined, modules: false },
            });
          else expect({ line, ...run }).toMatchObject({ line, exit: 0, ...ends });
        }
      }, 120_000);
  },
);
