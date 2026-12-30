/**
 * `save-exact`, `omit` and `package-lock` of npm 11.21.3, from a flag, `npm_config_*`, the project's
 * and the user's `.npmrc`: rifty's install does what npm does, or refuses the setting by its name.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Files, type NpmBesideRifty, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';

let both: NpmBesideRifty;
beforeAll(async () => {
  both = await npmBesideRifty({ plain: { '1.0.0': {} }, dev: { '1.0.0': {} } });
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
    expect(rifty.output, tier).toMatch(new RegExp(`setting '${name}'.*not supported`));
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

describe('package-lock', () => {
  const project = manifest({ dependencies: { plain: '1.0.0' } });
  it.each<[string, Files, string, RegExp]>([
    ['project .npmrc', { '.npmrc': 'package-lock=false\n' }, 'npm install', /\/project\/\.npmrc/],
    ['user .npmrc', { 'user.npmrc': 'package-lock=false\n' }, `${USER} npm install`, /user/],
    ['environment', {}, 'npm_config_package_lock=false npm install', /environment/],
    ['a package', { '.npmrc': 'package-lock=false\n' }, 'npm install dev', /\.npmrc/],
  ])('%s', ROW, async (_, settings, line, from) => {
    const files = { 'package.json': project, ...settings };
    await npmHonors(files, line, { 'package.json': project });
    await riftyRefuses(files, line, 'package-lock', from);
  });

  it('npm uninstall', ROW, async () => {
    const npm = await both.npmProject();
    await npm.write({ 'package.json': project });
    const { own: locked } = await npm.run('npm install --package-lock-only');
    const files = { ...locked, '.npmrc': 'package-lock=false\n' };
    expect((await both.npm(files, 'npm uninstall plain')).own).toHaveProperty(
      'package-lock.json',
      locked['package-lock.json'],
    );
    await riftyRefuses(files, 'npm uninstall plain', 'package-lock', /\.npmrc/);
  });

  it('npm ci reads the lock whatever it says: as npm', ROW, async () => {
    const npm = await both.npmProject();
    await npm.write({ 'package.json': project });
    const { own: locked } = await npm.run('npm install --package-lock-only');
    const files = { ...locked, '.npmrc': 'package-lock=false\n' };
    const { code, own, installed } = await both.npm(files, 'npm ci');
    expect(installed).toHaveProperty(['node_modules/plain/package.json']);
    for (const tier of TIERS)
      expect(await both.riftyOn(tier)(files, 'npm ci'), tier).toMatchObject({
        ...{ code, own, installed },
      });
  });
});
