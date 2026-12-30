/**
 * `save-exact`, `omit` and `package-lock` of npm 11.21.3, from a flag, `npm_config_*`, the project's
 * and the user's `.npmrc`: rifty's install does what npm does; `omit` it refuses by name.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Files,
  type NpmBesideRifty,
  type Outcome,
  npmBesideRifty,
} from './fixtures/npm-beside-rifty.ts';

let both: NpmBesideRifty;
beforeAll(async () => {
  both = await npmBesideRifty({
    plain: { '1.0.0': {}, '1.1.0': {} },
    dev: { '1.0.0': {} },
    tool: { '1.0.0': { bin: 'index.js', dependencies: { plain: '^1.0.0' } } },
    cmd: { '1.0.0': { bin: 'index.js' }, '2.0.0': { bin: 'index.js' } },
    holder: { '1.0.0': { dependencies: { cmd: '^1.0.0' } } },
  });
});
afterAll(() => both.close());

const manifest = (fields: object = {}) =>
  `${JSON.stringify({ name: 'app', version: '1.0.0', ...fields }, null, 2)}\n`;
const TIERS = ['coi', 'no-coi'] as const;
const ROW = { timeout: 60_000 };
/** The user's `.npmrc`, at the same path for both. */
const USER = 'npm_config_userconfig=$PWD/user.npmrc';

/** All a command leaves. Of npm's record the packages: the rest of it npm takes from a lock it read. */
const left = ({ code, own, installed, record }: Outcome) => ({
  ...{ code, own, installed },
  recorded: record?.packages ?? {},
});

describe('save-exact', () => {
  it.each<[string, Files, string]>([
    ['project .npmrc', { '.npmrc': 'save-exact=true\n' }, 'npm install plain@1.0.0'],
    ['user .npmrc', { 'user.npmrc': 'save-exact=true\n' }, `${USER} npm install plain@1.0.0`],
    ['npm_config_save_exact', {}, 'npm_config_save_exact=true npm install plain@1.0.0'],
    ['the flag', {}, 'npm install --save-exact plain@1.0.0'],
    ['-E', {}, 'npm install -E plain'],
    ['-D -E', {}, 'npm install -D -E dev'],
    // npm: one below stays.
    [
      '--no-save-exact over .npmrc',
      { '.npmrc': 'save-exact=true\n' },
      'npm i --no-save-exact plain',
    ],
    [
      'false in the environment over .npmrc',
      { '.npmrc': 'save-exact=true\n' },
      'npm_config_save_exact=false npm install plain',
    ],
    ['the flag over false', { '.npmrc': 'save-exact=false\n' }, 'npm install --save-exact plain'],
    ['false in .npmrc', { '.npmrc': 'save-exact=false\n' }, 'npm install plain@1.0.0'],
  ])('%s', ROW, async (_, files, line) => {
    const project = { 'package.json': manifest(), ...files };
    const npm = left(await both.npm(project, line));
    expect(npm.code).toBe(0);
    for (const tier of TIERS)
      expect(left(await both.riftyOn(tier)(project, line)), tier).toEqual(npm);
  });
});

/** What npm leaves with the setting, against what it leaves without it. */
async function npmHonors(files: Files, line: string, without: Files) {
  const npm = await both.npm(files, line);
  const plain = await both.npm(without, line.replace(/^npm_config_\w+=\S+ /, ''));
  expect(npm.code).toBe(0);
  expect(plain.code).toBe(0);
  expect({ own: npm.own, installed: npm.installed }).not.toEqual({
    own: { ...plain.own, ...files },
    installed: plain.installed,
  });
}

/** rifty refuses by name: as for the flag, exit 1 and nothing written. */
async function riftyRefuses(files: Files, line: string, name: string, from: RegExp) {
  for (const tier of TIERS) {
    const rifty = await both.riftyOn(tier)(files, line);
    expect(left(rifty), tier).toEqual({ code: 1, own: files, installed: {}, recorded: {} });
    expect(rifty.output, tier).toMatch(new RegExp(`does not do the setting '${name}', set in`));
    expect(rifty.output, tier).toMatch(from);
  }
}

describe('omit', () => {
  const project = manifest({ dependencies: { plain: '1.0.0' }, devDependencies: { dev: '1.0.0' } });
  it.each<[string, Files, string, string, RegExp]>([
    ['omit=dev', { '.npmrc': 'omit=dev\n' }, 'npm install', 'omit', /\/project\/\.npmrc/],
    ['production', { '.npmrc': 'production=true\n' }, 'npm install', 'production', /\.npmrc/],
    ['user .npmrc', { 'user.npmrc': 'omit=dev\n' }, `${USER} npm install`, 'omit', /user\.npmrc/],
    ['environment', {}, 'npm_config_omit=dev npm install', 'omit', /environment/],
    ['a package', { '.npmrc': 'omit=dev\n' }, 'npm install plain', 'omit', /\.npmrc/],
  ])('%s', ROW, async (_, settings, line, name, from) => {
    const files = { 'package.json': project, ...settings };
    await npmHonors(files, line, { 'package.json': project });
    await riftyRefuses(files, line, name, from);
  });

  it('npm ci', ROW, async () => {
    const npm = await both.npmProject();
    await npm.write({ 'package.json': project });
    const { own: locked } = await npm.run('npm install --package-lock-only');
    const files = { ...locked, '.npmrc': 'omit=dev\n' };
    await npmHonors(files, 'npm ci', locked);
    await riftyRefuses(files, 'npm ci', 'omit', /\.npmrc/);
  });

  // npm reads the user's file first; what it puts back stays back.
  it.each<[string, string, string]>([
    ['include=dev', 'omit=dev\ninclude=dev\n', ''],
    ['production=false below production', 'production=true\n', 'production=false\n'],
    ['include=dev below another include', 'include=optional\n', 'omit=dev\ninclude=dev\n'],
    ['nothing to leave out', 'omit=\noptional=true\nproduction=false\n', ''],
  ])('%s puts it back: as npm', ROW, async (_, own, user) => {
    const files = { 'package.json': project, '.npmrc': own, 'user.npmrc': user };
    const npm = left(await both.npm(files, `${USER} npm install`));
    expect(npm.installed).toHaveProperty(['node_modules/dev/package.json']);
    for (const tier of TIERS)
      expect(left(await both.riftyOn(tier)(files, `${USER} npm install`)), tier).toEqual(npm);
  });

  it('names the setting that does it, not another one there', ROW, async () => {
    const files = { 'package.json': project, '.npmrc': 'omit=dev\ninclude=dev\noptional=false\n' };
    await riftyRefuses(files, 'npm install', 'optional', /\.npmrc/);
    const flag = { 'package.json': project, '.npmrc': 'optional=true\n' };
    const { code, output } = await both.riftyOn('coi')(flag, 'npm install --omit=dev');
    expect(code).toBe(1);
    expect(output).toContain("flag '--omit' not supported");
  });
});

/** Each line in turn over the same files; after each, all that both leave. */
async function sameAsNpm(files: Files, lines: readonly string[]): Promise<void> {
  const theirs = await both.npmProject();
  await theirs.write(files);
  const tiers = await Promise.all(TIERS.map((tier) => both.riftyProject(tier)));
  for (const ours of tiers) await ours.write(files);
  for (const line of lines) {
    const npm = left(await theirs.run(line));
    for (const [at, ours] of tiers.entries())
      expect(left(await ours.run(line)), `${TIERS[at]}: ${line}`).toEqual(npm);
  }
}

const lockWith = (packages: object) => `${JSON.stringify({ lockfileVersion: 3, packages })}\n`;

describe('package-lock=false', () => {
  const project = manifest({ dependencies: { plain: '^1.0.0' } });
  const OFF = { '.npmrc': 'package-lock=false\n' };
  /** The lock npm makes of `plain@1.0.0`. */
  const locked = async () => {
    const npm = await both.npmProject();
    await npm.write({ 'package.json': manifest({ dependencies: { plain: '1.0.0' } }) });
    const { own } = await npm.run('npm install --package-lock-only');
    return { ...own, 'package.json': project };
  };

  it.each<[string, Files, readonly string[]]>([
    [
      'project .npmrc',
      OFF,
      ['npm install', 'npm install', 'npm install dev', 'npm uninstall dev', 'npm ci'],
    ],
    ['the flag', {}, ['npm install --no-package-lock', 'npm i dev --package-lock=false']],
    ['user .npmrc', { 'user.npmrc': OFF['.npmrc'] }, [`${USER} npm i`, `${USER} npm i -D dev`]],
    [
      'environment',
      {},
      ['npm_config_package_lock=false npm i', 'npm_config_package_lock=false npm i dev'],
    ],
  ])('%s', ROW, async (_, settings, lines) => {
    await sameAsNpm({ 'package.json': project, ...settings }, lines);
  });

  it('a lock that is there is neither read nor written', ROW, async () => {
    const files = { ...(await locked()), ...OFF };
    await sameAsNpm(files, ['npm install', 'npm install dev', 'npm uninstall plain']);
  });

  it(
    'with a lock there npm asks for each version anew, without one it keeps what is installed',
    ROW,
    async () => {
      const lines = ['npm install plain@1.0.0', 'npm install', 'npm install dev'];
      await sameAsNpm({ ...(await locked()), ...OFF }, lines);
      await sameAsNpm({ 'package.json': project, ...OFF }, lines);
    },
  );

  it('the command of a package that goes goes with it', ROW, async () => {
    await sameAsNpm({ 'package.json': manifest(), ...OFF }, [
      'npm install tool',
      'npm uninstall tool',
    ]);
  });

  it.each([
    ['npm uninstall tool', {}],
    ['npm install', { 'package.json': manifest() }],
  ])('a tree of a lock, without a record of it: %s', ROW, async (line, edited: Files) => {
    const projects = [await both.npmProject()];
    for (const tier of TIERS) projects.push(await both.riftyProject(tier));
    const outcomes = [];
    for (const one of projects) {
      await one.write({ 'package.json': manifest() });
      await one.run('npm install tool');
      await one.run('rm node_modules/.package-lock.json');
      await one.write({ ...OFF, ...edited });
      outcomes.push(left(await one.run(line)));
    }
    const [npm, ...ours] = outcomes;
    expect(npm!.installed).toEqual({});
    for (const [at, one] of ours.entries()) expect(one, TIERS[at]).toEqual(npm);
  });

  // `holder` had a `cmd` of its own, with its command; now a link goes there.
  it.each<[string, Files, readonly string[]]>([
    ['the lock changed too', {}, []],
    ['the lock is gone', {}, ['rm package-lock.json']],
    ['only package.json changed', {}, []],
    ['package-lock=false', OFF, []],
    ['package-lock=false, no record', OFF, ['rm node_modules/.package-lock.json']],
  ])('a package becomes a member: %s', ROW, async (name, settings, before) => {
    const dependencies = { cmd: '^2.0.0', holder: '1.0.0' };
    const edited = {
      'package.json': manifest({ dependencies, workspaces: ['pkgs/*'] }),
      'pkgs/holder/package.json': '{"name":"holder","version":"1.0.0"}\n',
      ...settings,
    };
    const projects = [await both.npmProject()];
    for (const tier of TIERS) projects.push(await both.riftyProject(tier));
    if (name === 'the lock changed too') {
      const other = await both.npmProject();
      await other.write(edited);
      const { own } = await other.run('npm install --package-lock-only');
      Object.assign(edited, { 'package-lock.json': own['package-lock.json'] });
    }
    const outcomes = [];
    for (const one of projects) {
      await one.write({ 'package.json': manifest({ dependencies }) });
      await one.run('npm install');
      for (const line of before) await one.run(line);
      await one.write(edited);
      outcomes.push(left(await one.run('npm install')));
    }
    const [npm, ...ours] = outcomes;
    expect(npm!.code).toBe(0);
    for (const [at, one] of ours.entries()) expect(one, TIERS[at]).toEqual(npm);
  });

  // [fault: corrupt-input]
  const bad = { version: '1.0.0', bin: [1] };
  it.each<[string, Files]>([
    ['null', { 'package-lock.json': 'null\n' }],
    ['of version 1', { 'package-lock.json': '{"lockfileVersion":1,"dependencies":{}}\n' }],
    ['with no entry', { 'package-lock.json': lockWith({ 'node_modules/plain': null }) }],
    ['with a command that is none', { 'package-lock.json': lockWith({ 'node_modules/x': bad }) }],
    ['a directory', { 'package-lock.json/file': '' }],
  ])('a lock not read stops nothing: %s', ROW, async (_, lock) => {
    await sameAsNpm({ 'package.json': project, ...OFF, ...lock }, ['npm install']);
  });

  it('back over a lock older than the tree, commands go with their packages', ROW, async () => {
    const files = { ...(await locked()), ...OFF, 'package.json': manifest() };
    const projects = [await both.npmProject()];
    for (const tier of TIERS) projects.push(await both.riftyProject(tier));
    const outcomes = [];
    for (const one of projects) {
      await one.write(files);
      await one.run('npm install tool');
      await one.write({ '.npmrc': '', 'package.json': manifest() });
      outcomes.push(left(await one.run('npm install')));
    }
    const [npm, ...ours] = outcomes;
    expect(npm!.installed).toEqual({});
    for (const [at, one] of ours.entries()) expect(one, TIERS[at]).toEqual(npm);
  });

  it('npm ci reads the lock whatever it says', ROW, async () => {
    const files = {
      ...(await locked()),
      'package.json': manifest({ dependencies: { plain: '1.0.0' } }),
      ...OFF,
    };
    await sameAsNpm(files, ['npm ci', 'npm install']);
  });
});
