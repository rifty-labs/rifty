/** `ignore-scripts` and `registry` as @npmcli/config of npm 11.21.3 reads them. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  npmIgnoreScripts,
  npmRegistry,
  takeIgnoreScripts,
} from '../../packages/workbench/src/glue/npm-config.ts';
import { extractNpm } from '../browser-unit/fixtures/npm-express/oracle.ts';

const DEFAULT = 'https://registry.npmjs.org/';
const VARIABLES = {
  YES: 'true',
  NO: 'false',
  EMPTY: '',
  SPACED: ' false ',
  UNDEFINED: 'undefined',
  HOST: 'own.test',
  KEY: 'ignore-scripts',
};
let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'npm-settings-'));
  extractNpm(dir);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function npm(rc: string, variables: Record<string, string>, args: readonly string[]) {
  const npmPath = join(dir, 'package');
  const require = createRequire(join(npmPath, 'package.json'));
  const Config = require('@npmcli/config');
  const cwd = mkdtempSync(join(dir, 'project-'));
  writeFileSync(join(cwd, 'package.json'), '{}');
  writeFileSync(join(cwd, '.npmrc'), rc);
  const config = new Config({
    ...require('@npmcli/config/lib/definitions'),
    npmPath,
    cwd,
    argv: ['node', 'npm', 'install', ...args],
    env: { ...variables, HOME: dir, npm_config_globalconfig: join(dir, 'none') },
  });
  await config.load();
  config.validate();
  return {
    ignoreScripts: Boolean(config.get('ignore-scripts')),
    registry: config.get('registry'),
    words: config.parsedArgv.remain.slice(1).filter((word: string) => word !== ''),
  };
}

async function rifty(rc: string, env: Record<string, string>, args: readonly string[]) {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/app');
  await vfs.writeFile('/app/.npmrc', rc);
  const at = { cwd: '/app', env };
  const { ignoreScripts, rest } = takeIgnoreScripts(args);
  return {
    ignoreScripts: await npmIgnoreScripts(vfs, at, ignoreScripts),
    registry: (await npmRegistry(vfs, at)) ?? DEFAULT,
    words: rest,
  };
}

const LINES = [
  ...[
    '',
    'true',
    'false',
    '1',
    '0',
    '00',
    'no',
    'null',
    'undefined',
    'False',
    'true ; c',
    'false#c',
  ],
  ...[
    '"false"',
    "'false'",
    '"0"',
    '${YES}',
    '${NO}',
    '${EMPTY}',
    '${NONE}',
    '${NONE?}',
    '\\${NO}',
    '" false "',
    '${SPACED}',
    '${UNDEFINED}',
  ],
].map((value) => `ignore-scripts=${value}`);

it.each([
  ...LINES,
  'ignore-scripts',
  '"ignore-scripts" = false',
  'ignore-scripts[]=false',
  '${KEY}=true',
  ';ignore-scripts=true',
  'ignore-scripts=true\nignore-scripts=false',
  '[section]\nignore-scripts=true',
  'registry=https://${HOST}/npm',
  'registry="https://quoted.test"',
  "registry = 'https://quoted.test/x'",
  'registry=https://plain.test#c',
  'registry=https://a${NONE?}.test',
])('.npmrc %j', async (rc) => {
  expect(await rifty(rc, VARIABLES, [])).toEqual(await npm(rc, VARIABLES, []));
});

it.each([
  'true',
  'false',
  '',
  ' ',
  ' false ',
  '0',
  '0x0',
  'null',
  'undefined',
  'x',
  '${NO}',
  '${UNDEFINED}',
])('npm_config_ignore_scripts=%j', async (value) => {
  const env = { ...VARIABLES, npm_config_ignore_scripts: value };
  for (const rc of ['', 'ignore-scripts=true'])
    expect(await rifty(rc, env, []), rc).toEqual(await npm(rc, env, []));
});

it.each([
  [['--ignore-scripts']],
  [['--no-ignore-scripts']],
  [['--ignore-scripts=false', 'ms']],
  [['--no-ignore-scripts=false']],
  [['--ignore-scripts', 'false', 'ms']],
  [['--ignore-scripts', 'ms']],
  // The text becomes a package's name.
  [['--ignore-scripts=0']],
  [['--ignore-scripts=']],
  [['--ignore-scripts', '--no-ignore-scripts']],
])('%j', async (args) => {
  for (const rc of ['', 'ignore-scripts=true'])
    expect(await rifty(rc, {}, args), rc).toEqual(await npm(rc, {}, args));
});

it('of one setting in both cases, the last', async () => {
  const [lower, upper] = ['npm_config_ignore_scripts', 'NPM_CONFIG_IGNORE_SCRIPTS'];
  for (const env of [
    { [lower]: 'false', [upper]: 'true' },
    { [upper]: 'true', [lower]: 'false' },
  ])
    expect(await rifty('', env, [])).toEqual(await npm('', env, []));
});
