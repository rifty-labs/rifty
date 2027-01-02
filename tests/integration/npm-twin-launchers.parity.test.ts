/**
 * Who holds `node_modules/.bin/<command>` when an optional package that needs a claimant fails:
 * npm 11.21.3 against rifty over one registry. `sass-embedded` runs over its twin `sass`, which
 * claims `sass` too; `aa-tool` and `zz-tool` claim `tool`, no twin. Scripts run in `/bin/sh` for both.
 */
import { execFile } from 'node:child_process';
import { mkdir, readlink, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  type InstallScript,
  RegistryClient,
  computeIntegrity,
  install,
} from '@riftydev/npm-client';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  SASS_TRIGGER as EMBEDDED,
  SASS_TRIGGER_VERSION as V,
  loadOfficialSassEntries,
} from '../../packages/npm-client/src/_test-fixtures/sass-embedded-substitution.ts';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { cli, withRegistry } from '../browser-unit/fixtures/npm-express/oracle.ts';

// Hang guard: a row is up to three npm and three rifty installs, rows run at once.
const ROW = { timeout: 120_000 };
type Fields = Readonly<Record<string, unknown>>;
const ROLLUP = '4.30.0';
const ESBUILD = '0.28.0';
const FAILS = { scripts: { preinstall: 'false' } };
const WASM = '@rollup/wasm-node';
const needs = (name: string, version: string) => ({ dependencies: { [name]: version } });
const BUNDLES = {
  bundleDependencies: ['in-bundle'],
  bundled: { 'in-bundle': needs(WASM, ROLLUP) },
};
/** Their tarballs answer 500. */
const OFFLINE = new Set(['opt-offline-needs-sass', 'opt-offline-needs-aa-tool']);
const SYNTHETIC: readonly (readonly [string, string, Fields])[] = [
  [
    EMBEDDED,
    V,
    {
      dependencies: { '@bufbuild/protobuf': '^2.5.0', immutable: '^5.1.5', rxjs: '^7.4.0' },
      bin: { sass: 'dist/bin/sass.js' },
      optionalDependencies: { 'sass-embedded-all-unknown': V, 'sass-embedded-linux-x64': V },
    },
  ],
  // What the native package has for a machine it knows no binary for: it needs `sass`.
  ['sass-embedded-all-unknown', V, { dependencies: { sass: V }, cpu: ['!arm', '!arm64', '!x64'] }],
  ['sass-embedded-linux-x64', V, { os: ['linux'], cpu: ['x64'] }],
  ['@bufbuild/protobuf', '2.12.0', {}],
  ['rxjs', '7.8.2', {}],
  ['@parcel/watcher', '2.5.1', {}],
  ['opt-needs-sass', '1.0.0', { dependencies: { sass: V }, ...FAILS }],
  [
    'opt-post-needs-sass',
    '1.0.0',
    { dependencies: { sass: V }, scripts: { postinstall: 'false' } },
  ],
  ['opt-plain-needs-sass', '1.0.0', { dependencies: { sass: V } }],
  ['opt-offline-needs-sass', '1.0.0', { dependencies: { sass: V } }],
  ['aa-tool', '1.0.0', { bin: { tool: 'aa.js' } }],
  ['zz-tool', '1.0.0', { bin: { tool: 'zz.js' } }],
  ['opt-needs-aa-tool', '1.0.0', { dependencies: { 'aa-tool': '1.0.0' }, ...FAILS }],
  ['opt-plain-needs-aa-tool', '1.0.0', { dependencies: { 'aa-tool': '1.0.0' } }],
  ['opt-offline-needs-aa-tool', '1.0.0', { dependencies: { 'aa-tool': '1.0.0' } }],
  ['opt-needs-zz-tool', '1.0.0', { dependencies: { 'zz-tool': '1.0.0' }, ...FAILS }],
  ['opt-plain-needs-zz-tool', '1.0.0', { dependencies: { 'zz-tool': '1.0.0' } }],
  ['rollup', ROLLUP, { bin: { rollup: 'dist/bin/rollup' } }],
  ['@rollup/wasm-node', ROLLUP, { bin: { rollup: 'dist/bin/rollup' } }],
  ['opt-needs-wasm-node', '1.0.0', { dependencies: { '@rollup/wasm-node': ROLLUP }, ...FAILS }],
  ['esbuild', ESBUILD, { bin: { esbuild: 'bin/esbuild' } }],
  ['esbuild-wasm', ESBUILD, { bin: { esbuild: 'bin/esbuild' } }],
  ['opt-needs-esbuild-wasm', '1.0.0', { dependencies: { 'esbuild-wasm': ESBUILD }, ...FAILS }],
  // `in-bundle` is in their tarballs, what it needs is not.
  ['in-bundle', '1.0.0', {}],
  ['opt-bundles', '1.0.0', { ...BUNDLES, ...needs('in-bundle', '1.0.0'), ...FAILS }],
  // As `npm pack` makes it: a peer is not in the tarball.
  [
    'opt-bundles-peer',
    '1.0.0',
    {
      ...{ ...BUNDLES, bundled: { 'in-bundle': { peerDependencies: { sass: V } } } },
      ...{ dependencies: { 'in-bundle': '1.0.0', sass: V }, ...FAILS },
    },
  ],
  [
    'opt-bundles-sass',
    '1.0.0',
    {
      ...{ ...BUNDLES, bundled: { 'in-bundle': needs('sass', V) } },
      ...{ ...needs('in-bundle', '1.0.0'), ...FAILS },
    },
  ],
  [
    'bundles-optional',
    '1.0.0',
    {
      bundleDependencies: ['in-bundle'],
      optionalDependencies: { 'in-bundle': '1.0.0' },
      bundled: { 'in-bundle': { ...needs(WASM, ROLLUP), ...FAILS } },
    },
  ],
  ['bundles', '1.0.0', { ...BUNDLES, ...needs('in-bundle', '1.0.0') }],
  ['opt-needs-bundles', '1.0.0', { ...needs('bundles', '1.0.0'), ...FAILS }],
  ['runs-rollup', '1.0.0', { scripts: { postinstall: 'test -e ../.bin/rollup' } }],
  ['runs-sass', '1.0.0', { scripts: { postinstall: 'test -e ../.bin/sass' } }],
  [
    'may-use-sass',
    '1.0.0',
    { peerDependencies: { sass: V }, peerDependenciesMeta: { sass: { optional: true } } },
  ],
  // `wrench` 2 goes to the top for `broad`, which then finds the copy its `helper` needs.
  ['broad', '1.0.0', { dependencies: { wrench: '*', helper: '1.0.0' } }],
  ['helper', '1.0.0', { dependencies: { wrench: '1.0.0' } }],
  ['helper', '2.0.0', {}],
  ['wrench', '1.0.0', {}],
  ['wrench', '2.0.0', { bin: { tool: 'wrench.js' } }],
  ['scripted', '1.0.0', { scripts: { postinstall: 'true' } }],
];

async function tarball(manifest: Fields, bundled: Fields = {}): Promise<Uint8Array> {
  const files = { 'package.json': JSON.stringify(manifest) } as Record<string, string>;
  for (const target of Object.values((manifest.bin ?? {}) as Record<string, string>))
    files[target] = `#!/usr/bin/env node\nconsole.log(${JSON.stringify(manifest.name)});\n`;
  for (const [name, fields] of Object.entries(bundled))
    files[`node_modules/${name}/package.json`] = JSON.stringify({
      ...{ name, version: '1.0.0' },
      ...(fields as Fields),
    });
  const entries = Object.entries(files).flatMap(([path, text]) => {
    const bytes = new TextEncoder().encode(text);
    return [buildHeader(`package/${path}`, bytes.length), padToBlock(bytes)];
  });
  return gzip(concat(...entries, TAR_TRAILER));
}

/** Of each name, the manifest (without `dist`) and tarball of its versions, the latest last. */
const published = new Map<string, Map<string, { manifest: Fields; bytes: Uint8Array }>>();
const publish = (manifest: Fields, bytes: Uint8Array) => {
  const { name, version } = manifest as { name: string; version: string };
  const versions = published.get(name) ?? new Map();
  published.set(name, versions.set(version, { manifest, bytes }));
};
let dir = '';
let origin = '';
let npmRuns: (args: string[]) => Promise<unknown>;
let close = () => {};
let closed: Promise<void> | undefined;

beforeAll(async () => {
  for (const { manifest, tarball: bytes } of await loadOfficialSassEntries()) {
    const { dist: _, ...rest } = manifest;
    publish(rest, bytes);
  }
  for (const [name, version, { bundled, ...fields }] of SYNTHETIC) {
    const manifest = { name, version, ...fields };
    publish(manifest, await tarball(manifest, bundled as Fields));
  }
  await new Promise<void>((ready, failed) => {
    closed = withRegistry(
      async (request, response) => {
        const path = decodeURIComponent(request.url ?? '/').slice(1);
        const [, of, at] = /^(.+)\/-\/(.+)\.tgz$/.exec(path) ?? [];
        const entries = published.get(of ?? path);
        if (!entries) return response.writeHead(404).end();
        if (of)
          return OFFLINE.has(of)
            ? response.writeHead(500).end()
            : response.end(entries.get(at!)!.bytes);
        const versions: Record<string, Fields> = {};
        for (const [version, { manifest, bytes }] of entries) {
          const dist = {
            tarball: `${origin}/${path}/-/${version}.tgz`,
            integrity: await computeIntegrity(bytes),
          };
          versions[version] = { ...manifest, dist };
        }
        const latest = [...entries.keys()].at(-1);
        return response.end(JSON.stringify({ name: path, 'dist-tags': { latest }, versions }));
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

type Strings = Readonly<Record<string, string>>;
interface Step {
  readonly dependencies: Strings;
  readonly optionalDependencies?: Strings;
  readonly bundleDependencies?: readonly string[];
  readonly ci?: true;
  /** Deleted before the step. */
  readonly rm?: string;
}
/** `command` → the package whose file it runs. */
type Launchers = Readonly<Record<string, string>>;
interface Client {
  run(step: Step): Promise<Launchers>;
}

const COMMANDS = ['sass', 'tool', 'rollup', 'esbuild'];
const ownerIn = (target: string) => /\.\.\/((?:@[^/]+\/)?[^/]+)\//u.exec(target)?.[1] ?? target;
const manifestOf = ({ dependencies, optionalDependencies = {}, bundleDependencies }: Step) =>
  JSON.stringify({
    ...{ name: 'app', version: '1.0.0', dependencies, optionalDependencies },
    bundleDependencies,
  });

let projects = 0;
async function npm(): Promise<Client> {
  const cwd = join(dir, `project-${projects++}`);
  await mkdir(cwd);
  return {
    async run(step) {
      if (step.rm) await rm(join(cwd, step.rm), { recursive: true, force: true });
      await writeFile(join(cwd, 'package.json'), manifestOf(step));
      const options = ['--no-audit', '--no-fund', '--fetch-retries=0', '--prefix', cwd];
      // Its own cache: a tarball another row fetched would not be asked for.
      await npmRuns([cli, step.ci ? 'ci' : 'install', ...options, '--cache', join(cwd, '.npm')]);
      const held = await Promise.all(
        COMMANDS.map(async (command) => {
          const target = await readlink(join(cwd, 'node_modules/.bin', command)).catch(() => null);
          return target === null ? [] : [[command, ownerIn(target)] as const];
        }),
      );
      return Object.fromEntries(held.flat());
    },
  };
}

async function rifty(): Promise<Client> {
  const { vfs, fsSync } = createMemoryFs();
  await vfs.mkdir('/app', { recursive: true });
  const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
  const scripts = {
    rename: async (from: string, to: string) => fsSync.renameSync(from, to),
    remove: (path: string) => vfs.rm(path, { recursive: true, force: true }),
    async run({ command, path }: InstallScript) {
      // The host's shell does not see the tree in memory.
      const [, launcher] = /^test -e (.+)$/.exec(command) ?? [];
      if (launcher) {
        const at = join(path, launcher);
        const target = await vfs.readlink(at).catch(() => null);
        const isThere = target !== null && (await vfs.exists(join(at, '..', target)));
        return { code: isThere ? 0 : 1, signal: null, stdout: '', stderr: '' };
      }
      const shell = promisify(execFile)('/bin/sh', ['-c', command], {
        env: { PATH: '/usr/bin:/bin' },
      });
      return shell.then(
        ({ stdout, stderr }) => ({ code: 0, signal: null, stdout, stderr }),
        ({ code, signal, stdout, stderr }) => ({ code, signal, stdout, stderr }),
      );
    },
  };
  return {
    async run(step) {
      if (step.rm) await vfs.rm(`/app/${step.rm}`, { recursive: true, force: true });
      await vfs.writeFile('/app/package.json', manifestOf(step));
      await install({
        ...{ vfs, cwd: '/app', registry, scripts, onSubstitution: () => {}, onWarning: () => {} },
        ...(step.ci && { frozenLockfile: true }),
      });
      const bin = '/app/node_modules/.bin';
      const names = (await vfs.exists(bin)) ? await vfs.readdir(bin) : [];
      const held = await Promise.all(
        names
          .filter(({ name }) => COMMANDS.includes(name))
          .map(async ({ name }) => {
            const target = await vfs.readlink(`${bin}/${name}`);
            const isThere = await vfs.exists(join(bin, target));
            return [name, isThere ? ownerIn(target) : `nothing: ${target}`] as const;
          }),
      );
      return Object.fromEntries(held);
    },
  };
}

const embedded = { [EMBEDDED]: V };
const a: Step = { dependencies: embedded };
const withOptional = (name: string, dependencies: Strings = embedded): Step => ({
  dependencies,
  optionalDependencies: { [name]: '1.0.0' },
});
const b = withOptional('opt-needs-sass');
const d = withOptional('opt-plain-needs-sass');
const ci = (step: Step): Step => ({ ...step, ci: true, rm: 'node_modules' });
const zz = { 'zz-tool': '1.0.0' };
const aa = { 'aa-tool': '1.0.0' };
const SASS_EMBEDDED = { sass: EMBEDDED };
const SASS = { sass: 'sass' };

/** Steps, each with the launchers npm leaves. rifty leaves the same. */
const HISTORIES: readonly {
  readonly name: string;
  readonly steps: readonly [Step, Launchers][];
}[] = [
  { name: 'sass-embedded alone', steps: [[a, SASS_EMBEDDED]] },
  { name: 'an optional package that needs sass fails its preinstall', steps: [[b, {}]] },
  {
    name: 'an optional package that needs sass fails its postinstall',
    steps: [[withOptional('opt-post-needs-sass'), {}]],
  },
  {
    name: 'its preinstall fails again on the next install',
    steps: [
      [b, {}],
      [b, {}],
    ],
  },
  {
    name: 'its preinstall fails again under npm ci',
    steps: [
      [b, {}],
      [ci(b), {}],
    ],
  },
  {
    name: 'an optional package that needs sass, swapped for one whose preinstall fails',
    steps: [
      [d, SASS],
      [b, {}],
    ],
  },
  { name: 'an optional package that needs sass installs', steps: [[d, SASS]] },
  {
    name: 'then npm ci and another install',
    steps: [
      [d, SASS],
      [ci(d), SASS],
      [d, SASS],
    ],
  },
  {
    name: 'added to sass-embedded',
    steps: [
      [a, SASS_EMBEDDED],
      [d, SASS],
    ],
  },
  {
    name: 'sass-embedded and sass both asked for',
    steps: [[{ dependencies: { ...embedded, sass: V } }, SASS]],
  },
  { name: 'sass asked for first', steps: [[{ dependencies: { sass: V, ...embedded } }, SASS]] },
  {
    name: 'tool: the claimant first by path fails',
    steps: [[withOptional('opt-needs-aa-tool', zz), {}]],
  },
  {
    name: 'tool: the claimant first by path installs',
    steps: [[withOptional('opt-plain-needs-aa-tool', zz), { tool: 'aa-tool' }]],
  },
  {
    name: 'tool: the claimant last by path installs',
    steps: [[withOptional('opt-plain-needs-zz-tool', aa), { tool: 'aa-tool' }]],
  },
  {
    name: 'its preinstall fails, then another package runs sass',
    steps: [[withOptional('opt-needs-sass', { ...embedded, 'runs-sass': '1.0.0' }), {}]],
  },
  {
    name: 'its preinstall fails, sass is an optional peer of another package',
    steps: [[withOptional('opt-needs-sass', { ...embedded, 'may-use-sass': '1.0.0' }), SASS]],
  },
  {
    name: 'the same of rollup, then another package runs rollup',
    steps: [[withOptional('opt-needs-wasm-node', { rollup: ROLLUP, 'runs-rollup': '1.0.0' }), {}]],
  },
  {
    name: 'esbuild, then an optional package that needs esbuild-wasm fails its preinstall',
    steps: [
      [{ dependencies: { esbuild: ESBUILD } }, { esbuild: 'esbuild' }],
      [withOptional('opt-needs-esbuild-wasm', { esbuild: ESBUILD }), {}],
    ],
  },
  {
    name: 'the project itself bundles the optional package that fails',
    steps: [[{ ...b, bundleDependencies: ['opt-needs-sass'] }, {}]],
  },
  {
    name: 'a package npm leaves with nobody asking for it, beside one with a script',
    steps: [
      [
        { dependencies: { broad: '1.0.0', helper: '2.0.0', scripted: '1.0.0' } },
        { tool: 'wrench' },
      ],
    ],
  },
];

it.concurrent.each(HISTORIES)('$name', ROW, async ({ steps }) => {
  const clients = [await npm(), await rifty()] as const;
  for (const [step, expected] of steps) {
    const [oracle, actual] = await Promise.all(clients.map((client) => client.run(step)));
    expect(oracle, 'npm').toEqual(expected);
    expect(actual, 'rifty').toEqual(oracle);
  }
});

const ON_ROLLUP = { rollup: 'rollup' };
const ON_TWIN = { rollup: WASM };
const rollup = { rollup: ROLLUP };
// TODO(backlog: npm-client/bundled-package-asks-for-a-twin): the command stays, but rifty has it on the twin.
it.concurrent.each([
  ['the failed optional package', withOptional('opt-bundles', rollup), ON_ROLLUP, ON_TWIN],
  [
    'a required one, and the bundled one fails',
    { dependencies: { ...rollup, 'bundles-optional': '1.0.0' } },
    ON_ROLLUP,
    ON_TWIN,
  ],
  ['what the failed one needs', withOptional('opt-needs-bundles', rollup), ON_ROLLUP, ON_TWIN],
  ['the failed optional package, of sass', withOptional('opt-bundles-sass'), {}, SASS],
  ['one that needs it too, a peer there', withOptional('opt-bundles-peer'), {}, SASS],
] as const)(
  'a package bundled without what it needs, by %s',
  ROW,
  async (_name, step, theirs, ours) => {
    const clients = [await npm(), await rifty()] as const;
    const [oracle, actual] = await Promise.all(clients.map((client) => client.run(step)));
    expect(oracle, 'npm').toEqual(theirs);
    expect(actual, 'rifty').toEqual(ours);
  },
);

// Declared (ADR-0633 for a removal; TODO(backlog: npm-client/launcher-of-a-failed-optional-claimant)):
// npm drops the launcher of a command that a failed optional package's claimant shares, rifty keeps
// the survivor's. Red when the divergence goes.
it.concurrent.each([
  ['a tarball fails', withOptional('opt-offline-needs-sass'), SASS_EMBEDDED, []],
  ['tool: a tarball fails', withOptional('opt-offline-needs-aa-tool', zz), { tool: 'zz-tool' }, []],
  [
    'esbuild: the holder survives',
    withOptional('opt-needs-esbuild-wasm', { esbuild: ESBUILD }),
    { esbuild: 'esbuild' },
    [],
  ],
  ['tool: the holder survives', withOptional('opt-needs-zz-tool', aa), { tool: 'aa-tool' }, []],
  ['the optional package removed', a, SASS_EMBEDDED, [d]],
] as const)(
  'the survivor of a failed optional claimant: %s',
  ROW,
  async (_name, step, survivor, before) => {
    const [real, ours] = [await npm(), await rifty()];
    for (const earlier of before) await Promise.all([real.run(earlier), ours.run(earlier)]);
    expect(await real.run(step), 'npm').toEqual({});
    expect(await ours.run(step), 'rifty').toEqual(survivor);
  },
);
