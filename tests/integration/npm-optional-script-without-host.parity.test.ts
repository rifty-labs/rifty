/** An optional package with an install script, where nobody runs scripts (`install()` without `scripts`: ensure,
 * `toolchain.install`, an embedder): npm 11.21.3 installs it and runs the script; rifty leaves it out and says so. */
import { RegistryClient, install } from '@riftydev/npm-client';
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type NpmBesideRifty, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';

/** Tells it ran in the project's own directory. */
const ran = (event: string, then = '') => ({
  scripts: { [event]: `echo ${event} >> "$INIT_CWD/ran"${then}` },
});
const one = (fields: object) => ({ '1.0.0': fields });
let beside: NpmBesideRifty;
beforeAll(async () => {
  beside = await npmBesideRifty({
    ...{
      pre: one(ran('preinstall')),
      in: one(ran('install')),
      post: { ...one(ran('postinstall')), '2.0.0': ran('postinstall') },
    },
    'asks-post': one({ optionalDependencies: { post: '1.0.0' } }),
    'asks-post-too': one({ optionalDependencies: { post: '1.0.0' } }),
    'asks-post-2': one({ optionalDependencies: { post: '2.0.0' } }),
    'needs-post': one({ dependencies: { post: '1.0.0' } }),
    addon: one({ scripts: { install: 'node-gyp rebuild' } }),
    linux: one({ os: ['linux'], ...ran('postinstall') }),
    aix: one({ os: ['aix'], ...ran('postinstall') }),
    // rifty refuses this version by another NotImplementedError.
    rollup: {
      '99.0.0': { optionalDependencies: { '@rollup/rollup-none': '1.0.0' }, ...ran('postinstall') },
    },
    fails: one(ran('postinstall', '; exit 3')),
    plain: one({}),
    // From node_modules/carrier: the project's directory d.
    carrier: one({ optionalDependencies: { d: 'file:../../d' } }),
    'needs-d': one({ dependencies: { d: 'file:../../d' }, bin: { tool: 'index.js' } }),
    'other-tool': one({ bin: { tool: 'index.js' } }),
  });
});
afterAll(() => beside?.close());

const manifest = (fields: object) => JSON.stringify({ name: 'app', version: '1.0.0', ...fields });
const optional = (name: string) => manifest({ optionalDependencies: { [name]: '1.0.0' } });

async function withoutHost(
  packageJson: string,
  {
    others = {},
    links: before = {},
    isHeard = true,
    ...options
  }: {
    others?: Record<string, string>;
    links?: Record<string, string>;
    isHeard?: boolean;
    ignoreScripts?: boolean;
    frozenLockfile?: boolean;
    foreignTree?: boolean;
    replacesTree?: boolean;
  } = {},
) {
  const memory = createMemoryFs();
  const vfs = new LinkResolvingVfs(memory.vfs, new LinkResolvingFsSync(memory.fsSync));
  await vfs.mkdir('/project', { recursive: true });
  for (const [path, text] of Object.entries({ ...others, 'package.json': packageJson })) {
    await vfs.mkdir(`/project/${path}`.replace(/\/[^/]+$/, ''), { recursive: true });
    await vfs.writeFile(`/project/${path}`, text);
  }
  for (const [path, target] of Object.entries(before)) {
    await vfs.mkdir(`/project/${path}`.replace(/\/[^/]+$/, ''), { recursive: true });
    await vfs.symlink(target, `/project/${path}`);
  }
  const warnings: string[] = [];
  const registry = new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const outcome = await install({
    ...{ vfs, cwd: '/project', registry, ...options },
    ...(isHeard && { onWarning: (line: string) => void warnings.push(line) }),
  }).then(
    () => 'resolves',
    (error: Error) => error.message,
  );
  const consoleWarnings = warn.mock.calls.map((args) => args.join(' '));
  warn.mockRestore();
  const files: Record<string, string> = {};
  const links: Record<string, string> = {};
  const walk = async (at: string): Promise<void> => {
    for (const { name, isDirectory, isSymbolicLink } of await vfs.readdir(`/project/${at}`)) {
      if (isDirectory) await walk(`${at}${name}/`);
      else if (!isSymbolicLink)
        files[`${at}${name}`] = await vfs.readFileText(`/project/${at}${name}`);
      else links[`${at}${name}`] = await vfs.readlink(`/project/${at}${name}`);
    }
  };
  await walk('');
  return { outcome, warnings, consoleWarnings, files, links };
}

const refusal = (id: string, event: string) =>
  `Not implemented: npm-client.lifecycle.${event} (${id} has an install script ("${event}"); --ignore-scripts installs without running it)`;
const leftOut = (name: string, event: string, id = `${name}@1.0.0`) =>
  `optional ${name} is left out: ${refusal(id, event)}; npm install in the terminal runs the script and keeps the package if it succeeds`;

it.each([
  ['preinstall', 'pre', optional('pre')],
  ['install', 'in', optional('in')],
  ['postinstall', 'post', optional('post')],
  ['postinstall, os linux', 'linux', optional('linux')],
  [
    'postinstall, optional to a dependency',
    'post',
    manifest({ dependencies: { 'asks-post': '1.0.0' } }),
  ],
])(
  '%s: npm runs it; left out with a warning, the terminal then installs it',
  async (title, name, packageJson) => {
    const event = title.split(',')[0]!;
    const files = { 'package.json': packageJson };
    const npm = await beside.npm(files, 'npm install');
    expect(npm.code).toBe(0);
    expect(npm.installed).toHaveProperty([`node_modules/${name}/package.json`]);
    expect(npm.own).toHaveProperty(['ran']);

    const ours = await withoutHost(packageJson);
    expect(ours.outcome).toBe('resolves');
    expect(ours.files).not.toHaveProperty([`node_modules/${name}/package.json`]);
    expect(ours.warnings).toEqual([leftOut(name, event)]);
    expect(ours.consoleWarnings).toEqual([]);

    // Where scripts run, `npm install` installs it and runs its script.
    const terminal = await beside.riftyProject('coi');
    await terminal.write(ours.files);
    const again = await terminal.run('npm install');
    expect(again.code).toBe(0);
    expect(again.installed).toHaveProperty([`node_modules/${name}/package.json`]);
    expect(again.own).toHaveProperty(['ran']);
  },
);

const member = {
  'packages/m/package.json': JSON.stringify({
    name: 'm',
    version: '1.0.0',
    optionalDependencies: { post: '1.0.0' },
  }),
};
it.each<[string, string, string[], Record<string, string>?]>([
  [
    'two that ask for one package: one line',
    manifest({ dependencies: { 'asks-post': '1.0.0', 'asks-post-too': '1.0.0' } }),
    [leftOut('post', 'postinstall')],
  ],
  [
    'two versions: a line each',
    manifest({ dependencies: { 'asks-post': '1.0.0', 'asks-post-2': '1.0.0' } }),
    [leftOut('post', 'postinstall'), leftOut('post', 'postinstall', 'post@2.0.0')],
  ],
  [
    'an alias: the name the program asks for',
    manifest({ optionalDependencies: { al: 'npm:post@1.0.0' } }),
    [leftOut('al', 'postinstall', 'post@1.0.0')],
  ],
  [
    'its dependency has the script',
    optional('needs-post'),
    [leftOut('needs-post', 'postinstall', 'post@1.0.0')],
  ],
  [
    'optional to a workspace member',
    manifest({ workspaces: ['packages/*'] }),
    [leftOut('post', 'postinstall')],
    member,
  ],
  [
    'optional to a directory',
    manifest({ dependencies: { m: 'file:packages/m' } }),
    [leftOut('post', 'postinstall')],
    member,
  ],
  [
    'an optional directory needs it',
    manifest({ optionalDependencies: { needy: 'file:packages/needy' } }),
    [
      leftOut('needy', 'postinstall', 'post@1.0.0').replace(
        'optional needy',
        'what optional needy needs',
      ),
    ],
    { 'packages/needy/package.json': JSON.stringify({ dependencies: { post: '1.0.0' } }) },
  ],
])('%s', async (_title, packageJson, lines, others = {}) => {
  const npm = await beside.npm({ 'package.json': packageJson, ...others }, 'npm install');
  expect(npm.own).toHaveProperty(['ran']);
  const ours = await withoutHost(packageJson, { others });
  expect(ours.outcome).toBe('resolves');
  expect([...ours.warnings].sort()).toEqual(lines);
  expect(ours.consoleWarnings).toEqual([]);
});

it('by the lock, which has no name of the script: npm names the group `install`', async () => {
  const packageJson = optional('post');
  const { files } = await withoutHost(packageJson);
  const others = { 'package-lock.json': files['package-lock.json']! };
  const ours = await withoutHost(packageJson, { others, frozenLockfile: true });
  expect(ours.outcome).toBe('resolves');
  expect(ours.warnings).toEqual([leftOut('post', 'install')]);
});

it('two links to one directory, or to the project: one line on the console', async () => {
  const packageJson = manifest({
    dependencies: { m: 'file:packages/m', self: 'file:.' },
    optionalDependencies: { nowhere: '1.0.0' },
  });
  const others = {
    'packages/m/package.json': JSON.stringify({ optionalDependencies: { aix: '1.0.0' } }),
  };
  const again = packageJson.replace('"m":', '"m2":"file:packages/m","m":');
  const ours = await withoutHost(again, { others });
  expect(ours.outcome).toBe('resolves');
  expect([...ours.consoleWarnings].sort()).toEqual([
    'npm: skipped optional dependency aix@1.0.0 (os: ["aix"])',
    expect.stringMatching(/^optional dependency nowhere@1\.0\.0 of app .*404$/),
  ]);
});

it('without `onWarning`: on the console, as before', async () => {
  const ours = await withoutHost(optional('post'), { isHeard: false });
  expect(ours.consoleWarnings).toEqual([
    `optional dependency post@1.0.0 of app could not be installed: ${refusal('post@1.0.0', 'postinstall')}`,
  ]);
});

it.each([
  ['addon', 'install'],
  ['fails', 'postinstall'],
])(
  '%s: its script fails in the terminal too, and the package leaves, as with npm',
  async (name, event) => {
    const files = { 'package.json': optional(name) };
    const ours = await withoutHost(files['package.json']);
    expect(ours.warnings).toEqual([leftOut(name, event)]);
    const terminal = await beside.riftyProject('coi');
    await terminal.write(ours.files);
    const again = await terminal.run('npm install');
    const npm = await beside.npm(files, 'npm install');
    for (const { code, installed, own } of [again, npm]) {
      expect(code).toBe(0);
      if (name === 'fails') expect(own).toHaveProperty(['ran']);
      expect(installed).not.toHaveProperty([`node_modules/${name}/package.json`]);
    }
  },
);

it('a required one is refused by name', async () => {
  const ours = await withoutHost(manifest({ dependencies: { post: '1.0.0' } }));
  expect(ours.outcome).toMatch(
    /^Not implemented: npm-client\.lifecycle\.postinstall \(post@1\.0\.0/,
  );
  expect(ours.warnings).toEqual([]);
});

it('one for another os is skipped as npm skips it', async () => {
  const files = { 'package.json': optional('aix') };
  const npm = await beside.npm(files, 'npm install');
  expect(npm.installed).not.toHaveProperty(['node_modules/aix/package.json']);
  const ours = await withoutHost(files['package.json']);
  expect(ours.outcome).toBe('resolves');
  expect(ours.files).not.toHaveProperty(['node_modules/aix/package.json']);
  expect(ours.warnings).toEqual([]);
  expect(ours.consoleWarnings).toEqual([
    'npm: skipped optional dependency aix@1.0.0 (os: ["aix"])',
  ]);
});

it('one left out for another reason is not told to have a script', async () => {
  const optionalDependencies = { rollup: '99.0.0', nowhere: '1.0.0' };
  const ours = await withoutHost(manifest({ optionalDependencies }));
  expect(ours.outcome).toBe('resolves');
  expect(ours.warnings).toEqual([]);
  expect([...ours.consoleWarnings].sort()).toEqual([
    expect.stringMatching(/^optional dependency nowhere@1\.0\.0 .*404$/),
    expect.stringMatching(
      /^optional dependency rollup@99\.0\.0 .*Not implemented: shadow-registry/,
    ),
  ]);
});

it('--ignore-scripts installs it, without a warning', async () => {
  const files = { 'package.json': optional('post') };
  const npm = await beside.npm(files, 'npm install --ignore-scripts');
  expect(npm.installed).toHaveProperty(['node_modules/post/package.json']);
  const ours = await withoutHost(files['package.json'], { ignoreScripts: true });
  expect(ours.outcome).toBe('resolves');
  expect(ours.files).toHaveProperty(['node_modules/post/package.json']);
  expect(ours.warnings).toEqual([]);
  expect(ours.consoleWarnings).toEqual([]);
});

it.each([
  ['runs', 'post'],
  ['fails', 'fails'],
])('where scripts run, a script that %s gets no warning, as with npm', async (_title, name) => {
  const files = { 'package.json': optional(name) };
  const npm = await beside.npm(files, 'npm install 2>&1 >/dev/null');
  expect(npm.output).not.toContain('left out');
  for (const tier of ['coi', 'no-coi'] as const) {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ours = await beside.riftyOn(tier)(files, 'npm install');
    const consoleWarnings = warn.mock.calls.map((args) => args.join(' '));
    warn.mockRestore();
    expect(ours.code).toBe(0);
    expect(ours.own).toHaveProperty(['ran']);
    expect(ours.output).not.toContain('left out');
    expect(consoleWarnings.filter((line) => line.includes(name))).toEqual([]);
    const there = `node_modules/${name}/package.json` in ours.installed;
    expect(there).toBe(`node_modules/${name}/package.json` in npm.installed);
  }
});

/** The project's directory `d`, with a script of its own. */
const directory = (then = '') => ({
  'd/package.json': JSON.stringify({ name: 'd', version: '1.0.0', ...ran('postinstall', then) }),
});
const directoryOf = (name: string, fields: object) => ({
  [`${name}/package.json`]: JSON.stringify({ name, version: '1.0.0', ...fields }),
});
const plain = { plain: '1.0.0' };
/** Title, package.json, the other directories, who the warning says is left out. */
const DIRECTORY_FORMS: [string, object, Record<string, string>, string][] = [
  [
    'optional to the project',
    { dependencies: plain, optionalDependencies: { d: 'file:d' } },
    {},
    'optional d',
  ],
  [
    'optional to a registry package',
    { dependencies: { ...plain, carrier: '1.0.0' } },
    {},
    'optional d',
  ],
  [
    'needed by an optional registry package',
    { dependencies: plain, optionalDependencies: { 'needs-d': '1.0.0' } },
    {},
    'optional needs-d',
  ],
  [
    'optional to a workspace member',
    { dependencies: plain, workspaces: ['w'] },
    directoryOf('w', { optionalDependencies: { d: 'file:../d' } }),
    'optional d',
  ],
  [
    'needed by an optional directory',
    { dependencies: plain, optionalDependencies: { a: 'file:a' } },
    directoryOf('a', { dependencies: { d: 'file:../d' } }),
    'what optional a needs',
  ],
];
const lockKeys = (text: string | undefined) =>
  Object.keys(JSON.parse(text ?? '{"packages":{}}').packages).sort();

describe.each([
  ['succeeds', ''],
  ['fails', '; exit 3'],
])('an optional directory whose own script %s', (outcome, then) => {
  it.each(DIRECTORY_FORMS)(
    '%s: left out with a warning, the rest installed',
    async (_t, fields, more, subject) => {
      const packageJson = manifest(fields);
      const others = { ...more, ...directory(then) };
      const npm = await beside.npm({ 'package.json': packageJson, ...others }, 'npm install');
      expect(npm.code).toBe(0);
      expect(npm.own.ran).toBe('postinstall\n');
      expect(npm.installed).toHaveProperty(['node_modules/plain/package.json']);
      expect('node_modules/d' in npm.installed).toBe(outcome === 'succeeds');

      const ours = await withoutHost(packageJson, { others });
      expect(ours.outcome).toBe('resolves');
      expect(ours.files).toHaveProperty(['node_modules/plain/package.json']);
      expect(Object.keys(ours.links)).toEqual(
        ['a', 'w'].filter((name) => `${name}/package.json` in more).map((n) => `node_modules/${n}`),
      );
      expect(ours.files).not.toHaveProperty(['node_modules/needs-d/package.json']);
      expect(ours.files).not.toHaveProperty(['ran']);
      expect(ours.warnings).toEqual([
        leftOut('d', 'postinstall', 'd').replace('optional d', subject),
      ]);
      expect(ours.consoleWarnings).toEqual([]);
      // npm's lock keeps it, as after a script that failed.
      expect(lockKeys(ours.files['package-lock.json'])).toEqual(
        lockKeys(npm.own['package-lock.json']),
      );

      // Where scripts run, `npm install` does as npm does.
      const terminal = await beside.riftyProject('coi');
      await terminal.write(ours.files);
      const again = await terminal.run('npm install');
      expect(again.code).toBe(0);
      expect(again.own.ran).toBe('postinstall\n');
      expect('node_modules/d' in again.installed).toBe(outcome === 'succeeds');
    },
  );
});

it('a required directory with a script is refused by name, as before', async () => {
  const packageJson = manifest({ dependencies: { ...plain, d: 'file:d' } });
  const ours = await withoutHost(packageJson, { others: directory() });
  expect(ours.outcome).toBe(refusal('d', 'postinstall'));
  expect(ours.warnings).toEqual([]);
  expect(ours.files).not.toHaveProperty(['node_modules/plain/package.json']);
});

it('an optional package and an optional directory, both with scripts: both left out, each told', async () => {
  const packageJson = manifest({ optionalDependencies: { post: '1.0.0', d: 'file:d' } });
  const ours = await withoutHost(packageJson, { others: directory() });
  expect(ours.outcome).toBe('resolves');
  expect([...ours.warnings].sort()).toEqual([
    leftOut('d', 'postinstall', 'd'),
    leftOut('post', 'postinstall'),
  ]);
  expect(ours.links).not.toHaveProperty(['node_modules/d']);
  expect(ours.files).not.toHaveProperty(['node_modules/post/package.json']);
});

it('a command an optional package left out claims too goes to the required one', async () => {
  const dependencies = { 'other-tool': '1.0.0' };
  const packageJson = manifest({ dependencies, optionalDependencies: { 'needs-d': '1.0.0' } });
  const npm = await beside.npm({ 'package.json': packageJson, ...directory() }, 'npm install');
  expect(npm.commands).toEqual({ 'node_modules/.bin/tool': 'needs-d' });
  const ours = await withoutHost(packageJson, { others: directory() });
  expect(ours.outcome).toBe('resolves');
  expect(ours.links).toEqual({ 'node_modules/.bin/tool': '../other-tool/index.js' });
});

it('an optional directory that is there already: refused as before, and it stays', async () => {
  const before = { dependencies: plain, optionalDependencies: { d: 'file:d' } };
  const files = { 'package.json': manifest(before), ...directory() };
  const added = manifest({ ...before, dependencies: { ...plain, 'other-tool': '1.0.0' } });
  const npm = await beside.npmProject();
  await npm.write(files);
  await npm.run('npm install');
  await npm.write({ 'package.json': added });
  // npm runs the script of a directory at every install: here nobody can.
  expect((await npm.run('npm install')).own.ran).toBe('postinstall\npostinstall\n');

  const there = await withoutHost(files['package.json'], { others: files, ignoreScripts: true });
  expect(there.links).toEqual({ 'node_modules/d': '../d' });
  const ours = await withoutHost(added, { others: there.files, links: there.links });
  expect(ours.outcome).toBe(refusal('d', 'postinstall'));
  expect(ours.warnings).toEqual([]);
  expect(ours.links).toEqual(there.links);
  expect(ours.files).toEqual({ ...there.files, 'package.json': added });
});

const needsD = { name: 'a', version: '1.0.0', dependencies: { c: 'file:../c', d: 'file:../d' } };
it.each<[string, object, Record<string, string>, Record<string, string>]>([
  [
    'itself, by a link with an absolute path',
    { optionalDependencies: { d: 'file:d' } },
    {},
    { 'node_modules/d': '/project/d' },
  ],
  [
    'another directory, by a link of the user',
    { workspaces: ['w'], dependencies: { d: 'file:c' } },
    directoryOf('w', { optionalDependencies: { d: 'file:../d' } }),
    { 'w/node_modules/d': '../../c' },
  ],
  [
    'what goes with it',
    { optionalDependencies: { a: 'file:a' } },
    { 'a/package.json': JSON.stringify(needsD) },
    { 'node_modules/a': '../a', 'node_modules/c': '../c' },
  ],
])('in the place of an optional directory there is %s: refused, all stays', async (...row) => {
  const [, fields, more, links] = row;
  const others = { ...more, ...directory(), ...directoryOf('c', {}) };
  const ours = await withoutHost(manifest(fields), { others, links });
  expect(ours.outcome).toBe(refusal('d', 'postinstall'));
  expect(ours.warnings).toEqual([]);
  expect(ours.links).toEqual(links);
});

it("another project's tree that is replaced says nothing of the directory", async () => {
  const packageJson = manifest({ optionalDependencies: { d: 'file:d' } });
  const ours = await withoutHost(packageJson, {
    ...{ others: directory(), links: { 'node_modules/d': '../d' } },
    ...{ foreignTree: true, replacesTree: true },
  });
  expect(ours.outcome).toBe('resolves');
  expect(ours.warnings).toEqual([leftOut('d', 'postinstall', 'd')]);
});

it('two optional directories, each with a script, one needs the other: both are told to go', async () => {
  const packageJson = manifest({ optionalDependencies: { a: 'file:a' } });
  const own = { ...ran('postinstall'), dependencies: { d: 'file:../d' } };
  const others = { ...directoryOf('a', own), ...directory() };
  const ours = await withoutHost(packageJson, { others });
  expect(ours.links).toEqual({});
  expect([...ours.warnings].sort()).toEqual([
    leftOut('a', 'postinstall', 'a'),
    leftOut('a', 'postinstall', 'd'),
  ]);
});
