/**
 * `"sass": "npm:sass-embedded@…"` where `sass-embedded` is in the tree too: the twin of `sass-embedded` has no place,
 * the alias holds it (backlog npm-client/sass-alias-over-twin-name). rifty's `npm install` / `npm ci` refuse by name,
 * as they did before with a raw TypeError: exit 1, the lock as it was, nothing of the alias installed. A fresh install
 * of the alias in `overrides` still ends 0. npm 11.21.3 writes the lock rifty starts from. Metadata has the real shape
 * of sass-embedded 1.100.0: two optional fallback packages that depend on `sass`; tarballs are generated.
 * The same of any alias in a twin's place: another package under the name `sass`, `esbuild-wasm` → `npm:esbuild@…`.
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
import sass from '../../tools/shadow-registry/src/fixtures/sass-1.100.0-registry.json';
import { cli, withRegistry } from '../browser-unit/fixtures/npm-express/oracle.ts';

type Fields = Record<string, unknown>;
const SASS = { dependencies: sass.dependencies, optionalDependencies: sass.optionalDependencies };
const REGISTRY: Record<string, Record<string, Fields>> = {
  chokidar: { '5.0.0': {} },
  immutable: { '5.1.5': {} },
  'source-map-js': { '1.2.1': {} },
  '@parcel/watcher': { '2.4.1': {} },
  'sass-embedded': {
    '1.100.0': {
      dependencies: { immutable: '^5.1.5' },
      optionalDependencies: {
        'sass-embedded-all-unknown': '1.100.0',
        'sass-embedded-linux-x64': '1.100.0',
        'sass-embedded-unknown-all': '1.100.0',
      },
    },
  },
  'sass-embedded-all-unknown': {
    '1.100.0': { cpu: ['!arm', '!arm64', '!riscv64', '!x64'], dependencies: { sass: '1.100.0' } },
  },
  'sass-embedded-unknown-all': {
    '1.100.0': {
      os: ['!android', '!darwin', '!linux', '!win32'],
      dependencies: { sass: '1.100.0' },
    },
  },
  'sass-embedded-linux-x64': { '1.100.0': { os: ['linux'], cpu: ['x64'] } },
  sass: { '1.100.0': SASS },
  'sass-fork': { '1.100.0': SASS },
  esbuild: { '0.28.0': {} },
  'esbuild-wasm': { '0.28.0': {} },
  'asks-sass-embedded': { '1.0.0': { dependencies: { 'sass-embedded': '1.100.0' } } },
};

const SE = { 'sass-embedded': '1.100.0' };
const ALIAS = 'npm:sass-embedded@1.100.0';
const refusal = (of: string, twin: string, holder: string, version: string) =>
  `npm: install failed: Not implemented: npm-client.twin-name-taken (${of}@${version} runs on ${twin}@${version}; node_modules/${twin} is ${holder}@${version} under the name ${twin})`;
const REFUSED = refusal('sass-embedded', 'sass', 'sass-embedded', '1.100.0');
/** Where the alias sits; which of rifty's commands meet it: a fresh install, or over npm's lock. */
const FORMS: readonly Readonly<{
  id: string;
  manifest: Fields;
  fresh: 'refused' | 'installs';
  said?: string;
  twin?: string;
}>[] = [
  {
    id: 'overrides (F12)',
    manifest: { devDependencies: SE, overrides: { sass: ALIAS } },
    fresh: 'installs',
  },
  {
    id: 'dependencies beside sass-embedded (F12d)',
    manifest: { dependencies: { ...SE, sass: ALIAS } },
    fresh: 'refused',
  },
  {
    id: 'dependencies, sass-embedded from a dependency (F12g)',
    manifest: { dependencies: { sass: ALIAS, 'asks-sass-embedded': '1.0.0' } },
    fresh: 'refused',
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
    fresh: 'refused',
  },
  {
    id: 'another package under the name sass',
    manifest: { dependencies: { ...SE, sass: 'npm:sass-fork@1.100.0' } },
    fresh: 'refused',
    said: refusal('sass-embedded', 'sass', 'sass-fork', '1.100.0'),
  },
  {
    id: 'esbuild-wasm → esbuild beside esbuild',
    manifest: { dependencies: { esbuild: '0.28.0', 'esbuild-wasm': 'npm:esbuild@0.28.0' } },
    fresh: 'refused',
    said: refusal('esbuild', 'esbuild-wasm', 'esbuild', '0.28.0'),
    twin: 'esbuild-wasm',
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
  twin: string,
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
    return {
      exit: run.exitCode,
      said: run.stderr.trim().split('\n').pop(),
      lock: await read('/app/package-lock.json'),
      twin: await read(`/app/node_modules/${twin}/package.json`),
    };
  } finally {
    await packages.quiesce();
  }
}

describe.each(['coi', 'no-coi'] as const)(
  "the alias `sass` → sass-embedded holds the twin's place, %s",
  (tier) => {
    for (const { id, manifest: fields, fresh, said = REFUSED, twin = 'sass' } of FORMS)
      it(id, async () => {
        const manifest = `${JSON.stringify({ name: 'app', version: '1.0.0', ...fields }, null, 2)}\n`;
        const npmLock = await npmLockOf(`${id}-${tier}`, manifest);
        for (const line of ['npm install', 'npm ci']) {
          const over = await rifty(manifest, npmLock, line, tier, twin);
          expect({ line, ...over }).toEqual({
            line,
            exit: 1,
            said,
            lock: npmLock,
            twin: undefined,
          });
        }
        const first = await rifty(manifest, undefined, 'npm install', tier, twin);
        if (fresh === 'refused')
          expect(first).toEqual({
            exit: 1,
            said,
            lock: undefined,
            twin: undefined,
          });
        else {
          expect(first.exit, first.said).toBe(0);
          expect(JSON.parse(first.twin ?? '{}')).toMatchObject({
            name: 'sass',
            version: '1.100.0',
          });
        }
      }, 120_000);
  },
);
