/**
 * `save-exact`, `omit` and `package-lock` of npm 11.21.3, from a flag, `npm_config_*`, the project's
 * and the user's `.npmrc`: rifty's install does what npm does; `omit` it refuses by name.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Files, type NpmBesideRifty, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';

let both: NpmBesideRifty;
beforeAll(async () => {
  both = await npmBesideRifty({ plain: { '1.0.0': {}, '1.1.0': {} }, dev: { '1.0.0': {} } });
});
afterAll(() => both.close());

const manifest = (fields: object = {}) =>
  `${JSON.stringify({ name: 'app', version: '1.0.0', ...fields }, null, 2)}\n`;
const TIERS = ['coi', 'no-coi'] as const;
const ROW = { timeout: 60_000 };
/** The user's `.npmrc`, at the same path for both. */
const USER = 'npm_config_userconfig=$PWD/user.npmrc';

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
    const { code, own, installed } = await both.npm(project, line);
    expect(code).toBe(0);
    for (const tier of TIERS)
      expect(await both.riftyOn(tier)(project, line), tier).toMatchObject({ code, own, installed });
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
    expect(rifty, tier).toMatchObject({ code: 1, own: files, installed: {} });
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

  it('include=dev puts it back: as npm', ROW, async () => {
    const files = { 'package.json': project, '.npmrc': 'omit=dev\ninclude=dev\n' };
    const { code, own, installed } = await both.npm(files, 'npm install');
    expect(installed).toHaveProperty(['node_modules/dev/package.json']);
    for (const tier of TIERS)
      expect(await both.riftyOn(tier)(files, 'npm install'), tier).toMatchObject({
        ...{ code, own, installed },
      });
  });
});

/** Each line in turn over the same files; after each, all that both leave. */
async function sameAsNpm(files: Files, lines: readonly string[]): Promise<void> {
  const theirs = await both.npmProject();
  await theirs.write(files);
  const tiers = await Promise.all(TIERS.map((tier) => both.riftyProject(tier)));
  for (const ours of tiers) await ours.write(files);
  for (const line of lines) {
    const { code, own, installed, record } = await theirs.run(line);
    for (const [at, ours] of tiers.entries())
      expect(await ours.run(line), `${TIERS[at]}: ${line}`).toMatchObject({
        ...{ code, own, installed, record },
      });
  }
}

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

  it('npm ci reads the lock whatever it says', ROW, async () => {
    const files = {
      ...(await locked()),
      'package.json': manifest({ dependencies: { plain: '1.0.0' } }),
      ...OFF,
    };
    await sameAsNpm(files, ['npm ci', 'npm install']);
  });
});
