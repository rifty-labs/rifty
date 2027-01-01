/**
 * `save-exact` and `omit` of npm 11.21.3, from a flag, `npm_config_*`, the project's and the user's
 * `.npmrc`: the first rifty's install does as npm, the second it refuses by name.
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
  both = await npmBesideRifty({ plain: { '1.0.0': {}, '1.1.0': {} }, dev: { '1.0.0': {} } });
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
    ['an empty save-prefix', { '.npmrc': 'save-prefix=\n' }, 'npm install plain@1.0.0'],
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
    ['only', { '.npmrc': 'only=prod\n' }, 'npm install', 'only', /\.npmrc/],
    // npm reads it before `validate` makes it false.
    ['production=0', { '.npmrc': 'production=0\n' }, 'npm install', 'production', /\.npmrc/],
    ['uninstall', { '.npmrc': 'omit=dev\n' }, 'npm uninstall plain', 'omit', /\.npmrc/],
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
    ['a type npm has not', 'omit=bogus\n', ''],
    ['no list', 'omit=null\ninclude=null\n', ''],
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
