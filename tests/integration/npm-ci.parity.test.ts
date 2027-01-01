/**
 * `npm ci`: npm 11.21.3 and rifty's npm start from the same files, over one local registry. Compared:
 * exit code, what npm says of a refusal, package.json and package-lock.json byte for byte, every file
 * below `node_modules` and npm's record of it.
 */
import { readFile } from 'node:fs/promises';
import { RegistryClient, computeIntegrity, install } from '@riftydev/npm-client';
import { planShadowSubstitutionsFromLockfile } from '@riftydev/npm-client/installed';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type Files,
  type NpmBesideRifty,
  type Outcome,
  type Published,
  type Run,
  npmBesideRifty,
  tarballOf,
} from './fixtures/npm-beside-rifty.ts';

// Hang guard: a row is up to five npm processes.
vi.setConfig({ testTimeout: 60_000 });

const TELL =
  'echo "$npm_package_optional|$npm_package_dev|$npm_package_peer|$npm_package_dev_optional" > told';
const SECRET = 'https://demo:example@example.invalid/archive';
const TOKEN = `npm_${'a1B2'.repeat(9)}`;
/** The one that fails has one inside nobody asks for, one beside for itself alone, and one its
 * carrier needs too. */
const CARRIER = {
  dependencies: { shared: '1.0.0' },
  optionalDependencies: { inside: '1.0.0' },
  bundleDependencies: ['inside', 'helper', 'shared'],
  bundled: {
    inside: {
      dependencies: { helper: '1.0.0', shared: '1.0.0' },
      scripts: { install: 'exit 6' },
      bundled: { within: {} },
    },
  },
};
const PUBLISHED: Published = {
  plain: { '1.0.0': {}, '1.1.0': {}, '2.0.0': {} },
  host: { '1.0.0': { dependencies: { plain: '^1.0.0' } } },
  command: { '1.0.0': { bin: { run: 'index.js' } } },
  // fsevents' shape, and one optional everywhere.
  watcher: { '1.0.0': { optionalDependencies: { 'aix-only': '1.0.0' } } },
  'aix-only': { '1.0.0': { os: ['aix'], scripts: { install: 'exit 1' } } },
  peered: { '1.0.0': { peerDependencies: { plain: '^1.0.0' } } },
  'maybe-peer': {
    '1.0.0': {
      peerDependencies: { scripted: '^2.0.0' },
      peerDependenciesMeta: { scripted: { optional: true } },
    },
  },
  scripted: { '1.0.0': { scripts: { postinstall: 'echo made > made.txt' } } },
  broken: { '1.0.0': { scripts: { postinstall: 'exit 3' } } },
  quiet: { '1.0.0': { scripts: { postinstall: `true ${SECRET}` } } },
  choosy: { '1.0.0': { engines: { node: '>=99', other: TOKEN } } },
  telling: {
    '1.0.0': { scripts: { postinstall: `echo --from=${SECRET}; echo ${SECRET} >&2; exit 4` } },
  },
  fragile: {
    '1.0.0': { dependencies: { esbuild: '0.28.0' }, scripts: { postinstall: 'exit 4' } },
  },
  bundling: {
    '1.0.0': {
      dependencies: { inner: '1.0.0' },
      bundleDependencies: ['inner'],
      bundled: { inner: { dependencies: { command: '1.0.0' } } },
    },
  },
  inner: { '1.0.0': {} },
  carrier: { '1.0.0': CARRIER, '1.1.0': CARRIER },
  // What a bundled package's scripts are told: of one asked for, and of one nobody asks for.
  told: {
    '1.0.0': {
      optionalDependencies: { asked: '1.0.0' },
      bundleDependencies: ['asked', 'unasked'],
      bundled: Object.fromEntries(
        ['asked', 'unasked'].map((name) => [name, { scripts: { postinstall: TELL } }]),
      ),
    },
  },
  // What it bundles can use a package for another platform, which is not in its tarball.
  holding: {
    '1.0.0': {
      dependencies: { held: '1.0.0' },
      bundleDependencies: ['held'],
      bundled: { held: { optionalDependencies: { rare: '1.0.0' } } },
    },
  },
  rare: { '1.0.0': { os: ['aix'], scripts: { install: 'exit 1' } }, '2.0.0': {} },
  // Its tarball bundles a package the registry does not tell of.
  silent: { '1.0.0': {} },
  // Its tarball is gone from the registry.
  withdrawn: { '1.0.0': {} },
  // What stands in: bcryptjs, esbuild-wasm from its own tarball; for lightningcss from ^1.23.0.
  bcrypt: { '6.0.0': { dependencies: { plain: '1.0.0' } } },
  bcryptjs: { '2.4.3': {}, '3.0.3': {} },
  lightningcss: { '1.22.1': {}, '1.33.0': {} },
  esbuild: {
    '0.28.0': { bin: { esbuild: 'index.js' }, scripts: { postinstall: 'exit 1' } },
  },
  'esbuild-wasm': { '0.28.0': { bin: { esbuild: 'bin/esbuild' } } },
};
const ESBUILD_WASM = new URL(
  './fixtures/registry/rollup-companions/packages/esbuild-wasm-0.28.0.tgz',
  import.meta.url,
);

let beside: NpmBesideRifty;
let origin = '';
let npm: Run;
let rifty: Run;

beforeAll(async () => {
  const wasm = new Uint8Array(await readFile(ESBUILD_WASM));
  beside = await npmBesideRifty(PUBLISHED, {
    'esbuild-wasm@0.28.0': wasm,
    'withdrawn@1.0.0': null,
    'silent@1.0.0': await tarballOf({
      ...{ name: 'silent', version: '1.0.0', bundleDependencies: ['unsaid'] },
      bundled: { unsaid: { scripts: { postinstall: TELL } } },
    }),
  });
  ({ origin, npm } = beside);
  rifty = beside.riftyOn('coi');
});

afterAll(() => beside.close());

const manifest = (fields: object) =>
  `${JSON.stringify({ name: 'app', version: '1.0.0', ...fields }, null, 2)}\n`;
const STALE = { 'node_modules/stale/index.js': 'stale', 'node_modules/.cache/x': 'x' };

/** A checkout with npm's own lock, and a `node_modules` of something else. */
async function locked(fields: object, now: object = fields, flag = ''): Promise<Files> {
  const { own, code, output } = await npm(
    { 'package.json': manifest(fields) },
    `npm install --ignore-scripts --package-lock-only ${flag}`,
  );
  expect(code, output).toBe(0);
  return { ...own, 'package.json': manifest(now), ...STALE };
}

/** `peered` wants `plain` 1. */
const conflict = { dependencies: { peered: '1.0.0', plain: '2.0.0' } };

describe('installs what the lock says and changes neither file', () => {
  const rows: readonly [string, () => Promise<Files>, string?][] = [
    [
      'every kind of dependency',
      () =>
        locked({
          dependencies: { host: '1.0.0', command: '1.0.0', watcher: '1.0.0', x: 'npm:plain@2.0.0' },
          devDependencies: { peered: '1.0.0' },
          optionalDependencies: { 'maybe-peer': '1.0.0' },
        }),
    ],
    [
      'a range moved within what the lock has',
      () => locked({ dependencies: { plain: '^1.0.0' } }, { dependencies: { plain: '^1.1.0' } }),
    ],
    [
      'a dependency that left package.json',
      () =>
        locked(
          { dependencies: { plain: '1.0.0', command: '1.0.0' } },
          { dependencies: { command: '1.0.0' } },
        ),
    ],
    ['the last dependency left', () => locked({ dependencies: { plain: '1.0.0' } }, {})],
    ['a project with no dependencies', () => locked({})],
    [
      'another name and version of the project',
      () =>
        locked(
          { dependencies: { plain: '1.0.0' } },
          { version: '2.0.0', dependencies: { plain: '1.0.0' } },
        ),
    ],
    [
      'an override the lock was made with',
      () => locked({ dependencies: { host: '1.0.0' }, overrides: { plain: '1.0.0' } }),
    ],
    [
      'a lock on one line',
      async () => {
        const files = await locked({ dependencies: { plain: '1.0.0' } });
        return {
          ...files,
          'package-lock.json': JSON.stringify(JSON.parse(files['package-lock.json']!)),
        };
      },
    ],
    [
      'words after the command',
      () => locked({ dependencies: { plain: '1.0.0' } }),
      'npm clean-install host',
    ],
    [
      '--ignore-scripts',
      () => locked({ scripts: { prepare: 'exit 1' }, dependencies: { broken: '1.0.0' } }),
      'npm ci --ignore-scripts',
    ],
    [
      'ignore-scripts in .npmrc',
      async () => ({
        ...(await locked({ scripts: { prepare: 'exit 1' }, dependencies: { broken: '1.0.0' } })),
        '.npmrc': 'ignore-scripts=true\n',
      }),
    ],
    [
      'a lock made under legacy-peer-deps, which .npmrc has',
      async () => ({
        ...(await locked(conflict, conflict, '--legacy-peer-deps')),
        '.npmrc': 'legacy-peer-deps=true\n',
      }),
    ],
    [
      '--legacy-peer-deps over a lock without the peer',
      () => locked({ dependencies: { peered: '1.0.0' } }, undefined, '--legacy-peer-deps'),
      'npm ci --legacy-peer-deps',
    ],
    ['--force', () => locked(conflict, conflict, '--force'), 'npm ci --force'],
  ];
  it.each(rows)('%s', async (_, project, line = 'npm ci') => {
    const files = await project();
    const [real, ours] = [await npm(files, line), await rifty(files, line)];
    expect(real.code, real.output).toBe(0);
    expect(ours.code, ours.output).toBe(0);
    expect(ours.output).not.toContain('WARNING');
    expect(real.own['package-lock.json']).toBe(files['package-lock.json']);
    expect(ours.own).toEqual(real.own);
    expect(ours.installed).toEqual(real.installed);
    // npm's names the project as the lock does; nothing reads that.
    expect(ours.record?.packages).toEqual(real.record?.packages);
    expect(ours.installed).not.toHaveProperty(['node_modules/stale/index.js']);
  });
});

/** npm's words up to its usage text. */
const refusal = ({ output }: Outcome) =>
  /npm error code EUSAGE\n.*?\n(?=npm error\nnpm error Clean install)/s.exec(output)?.[0] ?? '?';

describe('refuses a lock it cannot install, before it touches node_modules', () => {
  const plain = { dependencies: { plain: '1.0.0' } };
  const rows: readonly [string, () => Promise<Files>][] = [
    ['no lock', async () => ({ 'package.json': manifest(plain), ...STALE })],
    [
      'a lock that is not JSON',
      async () => ({
        ...(await locked(plain)),
        'package-lock.json': '{ "lockfileVersion": 3, <<<<<<< HEAD',
      }),
    ],
    ['another version', () => locked(plain, { dependencies: { plain: '2.0.0' } })],
    [
      'packages the lock does not have',
      () =>
        locked(plain, {
          ...plain,
          devDependencies: { command: '1.0.0' },
          optionalDependencies: { watcher: '1.0.0' },
        }),
    ],
    [
      'both at once',
      () => locked(plain, { dependencies: { plain: '1.1.0', host: '1.0.0', command: '1.0.0' } }),
    ],
    ['an alias', () => locked(plain, { dependencies: { plain: '1.0.0', x: 'npm:plain@2.0.0' } })],
    [
      'an override',
      () =>
        locked(
          { dependencies: { host: '1.0.0' } },
          { dependencies: { host: '1.0.0' }, overrides: { plain: '1.0.0' } },
        ),
    ],
    [
      'a replaced package',
      () => locked(plain, { dependencies: { plain: '1.0.0', bcrypt: '6.0.0' } }),
    ],
  ];
  it.each(rows)('%s', async (_, project) => {
    const files = await project();
    const [real, ours] = [await npm(files, 'npm ci'), await rifty(files, 'npm ci')];
    expect(real.code).toBe(1);
    expect(ours.output, real.output).toContain(refusal(real));
    expect(ours.code).toBe(1);
    expect({ ...ours.own, ...ours.installed }).toEqual(files);
    expect({ ...real.own, ...real.installed }).toEqual(files);
    for (const run of [npm, rifty]) {
      const silent = await run(files, 'npm ci --silent');
      expect([silent.code, silent.output]).toEqual([1, '']);
    }
  });

  it('a lock made under --legacy-peer-deps, without it: as npm', async () => {
    for (const fields of [conflict, { dependencies: { peered: '1.0.0' } }]) {
      const files = await locked(fields, fields, '--legacy-peer-deps');
      const [real, ours] = [await npm(files, 'npm ci'), await rifty(files, 'npm ci')];
      const said = ({ output }: Outcome) => /\b(?:ERESOLVE|EUSAGE)\b/.exec(output)?.[0];
      expect([ours.code, said(ours)], ours.output).toEqual([real.code, said(real)]);
      expect(ours.installed).toEqual(real.installed);
    }
  });

  it('npm-shrinkwrap.json, which rifty does not read, by its name', async () => {
    const { 'package-lock.json': lock, ...files } = await locked(plain);
    const project = { ...files, 'npm-shrinkwrap.json': lock! };
    expect((await npm(project, 'npm ci')).code).toBe(0);
    const ours = await rifty(project, 'npm ci');
    expect([ours.code, ours.output]).toEqual([1, expect.stringContaining('npm-shrinkwrap')]);
    expect({ ...ours.own, ...ours.installed }).toEqual(project);
  });

  // `omit-lockfile-registry-resolved` leaves the address out.
  it.each([
    ['', ''],
    [', which has no address', '--omit-lockfile-registry-resolved'],
  ])('[fault: corrupt-input] a tarball unlike the lock%s', async (_, flag) => {
    const files = await locked(plain, plain, flag);
    const lock = JSON.parse(files['package-lock.json']!);
    expect('resolved' in lock.packages['node_modules/plain']).toBe(flag === '');
    lock.packages['node_modules/plain'].integrity = await computeIntegrity(new Uint8Array([1]));
    const project = { ...files, 'package-lock.json': JSON.stringify(lock) };
    const [real, ours] = [await npm(project, 'npm ci'), await rifty(project, 'npm ci')];
    expect([real.code, ours.code]).toEqual([1, 1]);
    expect(real.output).toContain('EINTEGRITY');
    expect(ours.output).toContain('integrity mismatch for plain');
    // npm has emptied node_modules by then.
    expect({ ...ours.own, ...ours.installed }).toEqual(project);
  });
});

it('[fault: network] an optional package that is installed and cannot be fetched again leaves', async () => {
  const optionalDependencies = { withdrawn: '1.0.0' };
  const files = await locked({ dependencies: { plain: '^1.0.0' }, optionalDependencies });
  const project = {
    ...files,
    'node_modules/withdrawn/package.json': '{"name":"withdrawn","version":"1.0.0"}',
  };
  const [real, ours] = [await npm(project, 'npm ci'), await rifty(project, 'npm ci')];
  expect([real.code, ours.code], ours.output).toEqual([0, 0]);
  expect(Object.keys(real.installed)).toEqual([
    'node_modules/plain/index.js',
    'node_modules/plain/package.json',
  ]);
  expect(ours.installed).toEqual(real.installed);
  expect(ours.own).toEqual(real.own);
  expect(ours.record).toEqual(real.record);
});

it('runs the scripts of packages, then of the project, all of them every time', async () => {
  const events = ['preinstall', 'install', 'postinstall', 'prepublish', 'prepare', 'postprepare'];
  const scripts = Object.fromEntries(
    events.map((event) => [event, `echo "said $npm_lifecycle_event of $npm_command"`]),
  );
  const files = await locked({ scripts, dependencies: { scripted: '1.0.0' } });
  const said = ({ output }: Outcome) => output.match(/^said .*$/gm);
  for (const run of [npm, rifty]) {
    const first = await run(files, 'npm ci');
    expect(first.code, first.output).toBe(0);
    expect(said(first)).toEqual(events.map((event) => `said ${event} of ci`));
    const made = 'node_modules/scripted/made.txt';
    expect(first.installed[made]).toBe('made\n');
    const again = await run({ ...first.own, ...first.installed, [made]: 'edited' }, 'npm ci');
    expect(again.installed[made], again.output).toBe('made\n');
    expect(again.own).toEqual(first.own);
  }
});

it.each(['npm install', 'npm ci'])(
  "a project script's banner is redacted as npm's, and with json on stderr alone: %s",
  async (line) => {
    const scripts = { postinstall: `echo ${SECRET}` };
    const files =
      line === 'npm ci' ? await locked({ scripts }) : { 'package.json': manifest({ scripts }) };
    const banner = ({ output }: Outcome) => output.match(/^> .*$/gm);
    for (const [npmrc, words] of [
      ['', line],
      ['json=true\n', `${line} 2>/dev/null`],
      ['json=true\n', `${line} >/dev/null`],
    ]) {
      const given = { ...files, '.npmrc': npmrc! };
      const [real, ours] = [await npm(given, words!), await rifty(given, words!)];
      expect([real.code, ours.code], ours.output).toEqual([0, 0]);
      expect(banner(ours), ours.output).toEqual(banner(real));
      expect(banner(real) === null, real.output).toBe(words!.includes('2>'));
      // The script gets it whole.
      for (const { output } of [real, ours])
        expect(output.split('\n').includes(SECRET), output).toBe(!words!.includes(' >'));
    }
  },
);

it.each<[of: string, line: string, code: number, files: Files]>([
  [
    'the project',
    'npm install',
    3,
    { 'package.json': manifest({ scripts: { postinstall: `exit 3 # ${SECRET}` } }) },
  ],
  [
    'a package, with what it said',
    'npm install',
    4,
    { 'package.json': manifest({ dependencies: { telling: '1.0.0' } }) },
  ],
  [
    'a member',
    'cd sub && npm run t',
    5,
    {
      'package.json': manifest({ workspaces: ['sub'] }),
      'sub/package.json': JSON.stringify({
        ...{ name: 'sub', version: '1.0.0' },
        scripts: { t: `exit 5 # ${SECRET}` },
      }),
    },
  ],
])("the report of a failed script is redacted as npm's: of %s", async (_of, line, code, files) => {
  const [real, ours] = [await npm(files, line), await rifty(files, line)];
  const told = ({ output }: Outcome) => output.match(/^.*example\.invalid.*$/gm);
  expect([real.code, ours.code], ours.output).toEqual([code, code]);
  expect(told(real)?.join('\n'), real.output).toMatch(/^npm error command sh -c .*demo:\*{3}@/m);
  expect(told(ours), ours.output).toEqual(told(real));
});

it("a warning is redacted as npm's: scripts nobody has reviewed, an engine that does not fit", async () => {
  const files = { 'package.json': manifest({ dependencies: { quiet: '1.0.0', choosy: '1.0.0' } }) };
  const [real, ours] = [await npm(files, 'npm install'), await rifty(files, 'npm install')];
  const scripts = ({ output }: Outcome) => output.match(/^npm warn .*postinstall.*$/gm);
  expect(scripts(real)?.join(), real.output).toContain('https://demo:***@');
  expect(scripts(ours), ours.output).toEqual(scripts(real));
  // npm lays the engines out in its own way.
  for (const { output } of [real, ours]) {
    expect(output).toMatch(/^npm warn EBADENGINE .*npm_\*{3}/m);
    expect(output).not.toContain(TOKEN);
  }
});

it('a script that fails ends it with that code and leaves no package', async () => {
  const files = await locked({ dependencies: { broken: '1.0.0', plain: '1.0.0' } });
  const [real, ours] = [await npm(files, 'npm ci'), await rifty(files, 'npm ci')];
  expect([real.code, real.installed]).toEqual([3, {}]);
  expect([ours.code, ours.installed, ours.record], ours.output).toEqual([3, {}, null]);
  expect(ours.own).toEqual(real.own);
});

it.each(['npm install', 'npm ci'])(
  'an optional package bundled in a required one whose script fails leaves alone: %s',
  async (line) => {
    const fields = { dependencies: { carrier: '1.0.0', plain: '1.0.0' } };
    const files = line === 'npm ci' ? await locked(fields) : { 'package.json': manifest(fields) };
    const [real, ours] = [await npm(files, line), await rifty(files, line)];
    expect([real.code, ours.code], ours.output).toEqual([0, 0]);
    expect(Object.keys(real.installed)).toEqual([
      'node_modules/carrier/index.js',
      'node_modules/carrier/node_modules/shared/package.json',
      'node_modules/carrier/package.json',
      'node_modules/plain/index.js',
      'node_modules/plain/package.json',
    ]);
    expect(ours.installed).toEqual(real.installed);
    expect(ours.own).toEqual(real.own);
    expect(ours.record).toEqual(real.record);
  },
);

it('[fault: torn-state] it is back when a required package fails after it', async () => {
  const fields = { dependencies: { carrier: '1.0.0' } };
  const states = [];
  for (const project of [await beside.npmProject(), await beside.riftyProject('coi')]) {
    await project.write({ 'package.json': manifest(fields) });
    const before = await project.run('npm install --ignore-scripts');
    const inside = 'node_modules/carrier/node_modules/inside/package.json';
    expect(before.installed, before.output).toHaveProperty([inside]);
    const { code, own, installed, record } = await project.run('npm install carrier@1.1.0 broken');
    expect({ own, installed, record }).toEqual({
      ...{ own: before.own, installed: before.installed, record: before.record },
    });
    states.push({ code, own, installed, record });
  }
  expect(states[0]!.code).toBe(3);
  expect(states[1]).toEqual(states[0]);
});

it.each(['npm install', 'npm ci'])(
  "a bundled package's script is told its own marks; of one nobody asks for, every one: %s",
  async (line) => {
    const fields = { dependencies: { told: '1.0.0' } };
    const files = line === 'npm ci' ? await locked(fields) : { 'package.json': manifest(fields) };
    const [real, ours] = [await npm(files, line), await rifty(files, line)];
    expect([real.code, ours.code], ours.output).toEqual([0, 0]);
    const told = ({ installed }: Outcome) =>
      ['asked', 'unasked'].map((name) => installed[`node_modules/told/node_modules/${name}/told`]);
    expect(told(real)).toEqual(['1|||\n', '1|1|1|\n']);
    expect(told(ours)).toEqual(told(real));
    expect(ours.own).toEqual(real.own);
  },
);

it.each(['npm install', 'npm ci'])(
  'no script runs of a bundled package neither the registry nor the lock tells of: %s',
  async (line) => {
    const fields = { dependencies: { silent: '1.0.0' } };
    const files = line === 'npm ci' ? await locked(fields) : { 'package.json': manifest(fields) };
    const [real, ours] = [await npm(files, line), await rifty(files, line)];
    expect([real.code, ours.code], ours.output).toEqual([0, 0]);
    const unsaid = 'node_modules/silent/node_modules/unsaid';
    expect(real.installed).toHaveProperty([`${unsaid}/package.json`]);
    expect(real.installed).not.toHaveProperty([`${unsaid}/told`]);
    expect(ours.installed).toEqual(real.installed);
    expect(ours.own).toEqual(real.own);
    expect(ours.record).toEqual(real.record);
  },
);

it.each(['npm install', 'npm ci'])(
  "a bundled package's script npm runs is refused by name where nobody runs it: %s",
  async (line) => {
    const fields = { dependencies: { told: '1.0.0' } };
    const files = line === 'npm ci' ? await locked(fields) : { 'package.json': manifest(fields) };
    const real = await npm(files, line);
    expect(real.code, real.output).toBe(0);
    expect(real.installed).toHaveProperty(['node_modules/told/node_modules/asked/told']);
    // As the Workbench's own install when a project opens: no `scripts`.
    const vfs = new MemoryVfs();
    await vfs.mkdir('/project', { recursive: true });
    const own = ['package.json', 'package-lock.json'].filter((name) => files[name] !== undefined);
    for (const name of own) await vfs.writeFile(`/project/${name}`, files[name]!);
    const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
    const options = { vfs, registry, cwd: '/project', frozenLockfile: line === 'npm ci' };
    // A frozen lock refuses before a download: it tells only that there is one of the three.
    const event = line === 'npm ci' ? 'install' : 'postinstall';
    await expect(install(options)).rejects.toThrow(
      `npm-client.lifecycle.${event} (asked@1.0.0, bundled in told@1.0.0, has an install script`,
    );
    expect((await vfs.readdir('/project')).map(({ name }) => name).sort()).toEqual(own.sort());
  },
);

it('a package only a bundled one asks for, and not in the tarball, is not refused as bundled', async () => {
  // Of the other `rare` at the top: the next install has the first one below `holding`.
  const files = { 'package.json': manifest({ dependencies: { holding: '1.0.0', rare: '2.0.0' } }) };
  const project = await beside.npmProject();
  await project.write(files);
  const vfs = new MemoryVfs();
  await vfs.mkdir('/project', { recursive: true });
  await vfs.writeFile('/project/package.json', files['package.json']);
  const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
  const absent = 'node_modules/holding/node_modules/rare';
  for (const _ of ['first', 'again']) {
    const real = await project.run('npm install');
    expect(real.code, real.output).toBe(0);
    expect(real.installed).not.toHaveProperty([`${absent}/package.json`]);
    await install({ vfs, registry, cwd: '/project' });
    expect(await vfs.exists(`/project/${absent}`)).toBe(false);
    expect(await vfs.exists('/project/node_modules/holding/node_modules/held')).toBe(true);
  }
});

it("the project's own script that fails ends it with that code and leaves the packages", async () => {
  const scripts = { prepare: 'exit 5' };
  const files = await locked({ scripts, dependencies: { plain: '1.0.0' } });
  const [real, ours] = [await npm(files, 'npm ci'), await rifty(files, 'npm ci')];
  expect([real.code, ours.code], ours.output).toEqual([5, 5]);
  expect(real.installed).toHaveProperty(['node_modules/plain/package.json']);
  expect(ours.installed).toEqual(real.installed);
  expect(ours.own).toEqual(real.own);
});

it.each([
  ['addresses', []],
  ['addresses and integrity', ['integrity']],
])("a lock without %s: the packages and edges are the lock's", async (_, without) => {
  const fields = { dependencies: { host: '1.0.0' } };
  const files = await locked(fields, fields, '--omit-lockfile-registry-resolved');
  const lock = JSON.parse(files['package-lock.json']!);
  // As a registry whose metadata now says more than it did when the lock was made.
  for (const field of ['dependencies', ...without])
    Reflect.deleteProperty(lock.packages['node_modules/host'], field);
  Reflect.deleteProperty(lock.packages, 'node_modules/plain');
  const project = { ...files, 'package-lock.json': JSON.stringify(lock) };
  const [real, ours] = [await npm(project, 'npm ci'), await rifty(project, 'npm ci')];
  expect([real.code, ours.code], real.output + ours.output).toEqual([0, 0]);
  expect(real.installed).not.toHaveProperty(['node_modules/plain/package.json']);
  expect(ours.installed).toEqual(real.installed);
  expect(ours.own).toEqual(real.own);
});

it('a lock without what a tarball brings: that is there, what it asks for is not', async () => {
  const files = await locked({ dependencies: { bundling: '1.0.0' } });
  const lock = JSON.parse(files['package-lock.json']!);
  for (const path of Object.keys(lock.packages))
    if (/inner|command/.test(path)) Reflect.deleteProperty(lock.packages, path);
  const project = { ...files, 'package-lock.json': JSON.stringify(lock) };
  const [real, ours] = [await npm(project, 'npm ci'), await rifty(project, 'npm ci')];
  expect([real.code, ours.code], real.output + ours.output).toEqual([0, 0]);
  expect(real.installed).toHaveProperty(['node_modules/bundling/node_modules/inner/package.json']);
  expect(real.installed).not.toHaveProperty(['node_modules/command/package.json']);
  expect(ours.installed).toEqual(real.installed);
  expect(ours.own).toEqual(real.own);
});

describe('with a replaced package', () => {
  const replaced = { dependencies: { bcrypt: '^6.0.0', esbuild: '^0.28.0', command: '1.0.0' } };

  it("keeps npm's lock; what stands in for the package is in node_modules", async () => {
    const files = await locked(replaced);
    const ours = await rifty(files, 'npm ci');
    expect(ours.code, ours.output).toBe(0);
    expect(ours.output).toContain('bcryptjs@3.0.3');
    expect(ours.own).toEqual({
      'package.json': files['package.json'],
      'package-lock.json': files['package-lock.json'],
    });
    expect(ours.installed).toHaveProperty(['node_modules/esbuild-wasm/esbuild.wasm']);
    const { packages } = JSON.parse(files['package-lock.json']!);
    const there = ours.record?.packages as Record<string, { version: string }>;
    for (const path of Object.keys(packages).filter(Boolean))
      expect(there[path]?.version, path).toBe(packages[path].version);

    const { substitutions } = planShadowSubstitutionsFromLockfile(ours.record);
    expect(substitutions.map(({ trigger }) => trigger.name)).toEqual(['esbuild']);

    // A later `npm install` finds the same tree.
    const after = { ...ours.own, ...ours.installed };
    const installed = await rifty(after, 'npm install');
    expect(installed.installed).toEqual(ours.installed);
    const own = installed.own['package-lock.json']!;
    for (const [path, entry] of Object.entries(packages))
      expect(JSON.parse(own).packages[path], path).toMatchObject(entry as object);

    // Its lock, with the substitute in it, is one both take.
    const written = { ...files, ...installed.own };
    for (const run of [npm, rifty]) {
      const again = await run(written, 'npm ci --ignore-scripts');
      expect(again.code, again.output).toBe(0);
      expect(again.own).toEqual(installed.own);
      if (run === rifty) expect(again.installed).toEqual(ours.installed);
    }
  });

  it.each([
    ['npm uninstall bcrypt esbuild', replaced],
    ['npm install', { dependencies: { command: '1.0.0' } }],
  ])('what stood in for a package leaves with it: %s', async (line, now) => {
    const { own, installed, record } = await rifty(await locked(replaced), 'npm ci');
    expect(installed).toHaveProperty(['node_modules/bcryptjs/package.json']);
    const project = {
      ...{ ...own, ...installed, 'package.json': manifest(now) },
      'node_modules/.package-lock.json': JSON.stringify(record),
    };
    const after = await rifty(project, line);
    expect(after.code, after.output).toBe(0);
    expect(Object.keys(after.installed)).toEqual([
      'node_modules/.bin/run',
      'node_modules/command/index.js',
      'node_modules/command/package.json',
    ]);
  });

  it('[fault: network] names the project lock when its substitute does not come', async () => {
    const { own } = await rifty(await locked(replaced), 'npm install --ignore-scripts');
    const lock = JSON.parse(own['package-lock.json']!);
    lock.packages['node_modules/esbuild-wasm'].resolved = `${origin}/gone.tgz`;
    const files = { ...own, 'package-lock.json': JSON.stringify(lock) };
    const ours = await rifty(files, 'npm ci');
    expect(ours.code).toBe(1);
    expect(ours.output).toContain('esbuild-wasm');
    expect(ours.output).not.toContain('Eddy');
  });

  it('its record names no substitute that left with a failed optional package', async () => {
    const files = await locked({ optionalDependencies: { fragile: '1.0.0' } });
    const ours = await rifty(files, 'npm ci');
    expect(ours.code, ours.output).toBe(0);
    expect(ours.installed).toEqual({});
    expect(planShadowSubstitutionsFromLockfile(ours.record).substitutions).toEqual([]);
  });

  it("leaves the project's own copy of the substitute as the lock has it", async () => {
    const files = await locked(
      { dependencies: { bcrypt: '6.0.0', bcryptjs: '2.4.3' } },
      { dependencies: { bcrypt: '6.0.0', bcryptjs: '>=2' } },
    );
    const [real, ours] = [await npm(files, 'npm ci'), await rifty(files, 'npm ci')];
    expect([real.code, ours.code], ours.output).toEqual([0, 0]);
    const versionAt = ({ installed }: Outcome, path: string) =>
      JSON.parse(installed[`node_modules/${path}/package.json`]!).version;
    expect([versionAt(real, 'bcryptjs'), versionAt(ours, 'bcryptjs')]).toEqual(['2.4.3', '2.4.3']);
    expect(versionAt(ours, 'bcrypt/node_modules/bcryptjs')).toBe('3.0.3');
  });

  it.each(['dependencies', 'optionalDependencies'])(
    'never picks another version than the lock has, nor goes on without it: %s',
    async (kind) => {
      const files = {
        ...(await locked({ [kind]: { lightningcss: '~1.22.0' } })),
        'node_modules/.cache/keep': 'mine',
      };
      const ours = await beside.riftyOn('no-coi')(files, 'npm ci');
      expect(ours.code).toBe(1);
      expect(ours.output).toContain('lightningcss@1.22.1');
      expect({ ...ours.own, ...ours.installed }).toEqual(files);
    },
  );
});

it('install({ frozenLockfile, updateNames, uninstall }) changes nothing of the lock', async () => {
  const files = await locked(
    { dependencies: { plain: '1.0.0' } },
    { dependencies: { plain: '^1.0.0' } },
  );
  const vfs = new MemoryVfs();
  await vfs.mkdir('/project', { recursive: true });
  for (const name of ['package.json', 'package-lock.json'])
    await vfs.writeFile(`/project/${name}`, files[name]!);
  const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
  const asks = { frozenLockfile: true, updateNames: ['plain'], uninstall: ['plain'] };
  const options = { vfs, registry, cwd: '/project', ...asks };
  const { packages } = await install(options as Parameters<typeof install>[0]);
  expect(packages.map(({ version }) => version)).toEqual(['1.0.0']);

  // Nor does it pass over the project's scripts, which an uninstall does not run.
  const manifest = { ...JSON.parse(files['package.json']!), scripts: { postinstall: 'exit 42' } };
  await vfs.writeFile('/project/package.json', JSON.stringify(manifest));
  await expect(install(options as Parameters<typeof install>[0])).rejects.toThrow(
    'npm-client.lifecycle.postinstall',
  );
});
