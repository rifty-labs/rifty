/** What `ps` and `pgrep -f` show of an `npm`: npm 11.21.3's own `process.title`. */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { npmTitle } from '../../packages/workbench/src/glue/shell-processes.ts';
import { extractNpm } from '../browser-unit/fixtures/npm-express/oracle.ts';

let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'npm-title-'));
  extractNpm(dir);
  const write = `require('node:fs').writeFileSync(process.env.TITLE, process.title)`;
  writeFileSync(join(dir, 'title.cjs'), `process.on('exit', () => ${write});`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const LONG = `npm_${'a'.repeat(36)}`;
const cli = () => join(dir, 'package/bin/npm-cli.js');
it.each([
  'config get registry',
  'config get registry --registry=http://joe:S3cret@own.test/',
  'config get registry --//own.test/:_authToken=S3cret',
  'config get --regi=http://joe:S3cret@own.test/ registry -- scope',
  'config get http://joe:S3cret@own.test/x',
  'config get http://joe:S3cret@own.test:81/x plain',
  `config get ${LONG}`,
])('npm %s', async (line) => {
  const file = join(dir, 'title');
  const env = {
    ...{ HOME: dir, TITLE: file, NODE_OPTIONS: `--require=${join(dir, 'title.cjs')}` },
    npm_config_update_notifier: 'false',
  };
  const npm = promisify(execFile)(process.execPath, [cli(), ...line.split(' ')], { env, cwd: dir });
  // It refuses to print a login.
  await npm.catch(() => {});
  const title = readFileSync(file, 'utf8');
  expect(title).not.toMatch(/S3cret|aaaa/);
  expect(npmTitle(`npm ${line}`)).toBe(title);
  expect(npmTitle(`node /usr/local/lib/node_modules/npm/bin/npm-cli.js ${line}`)).toBe(title);
});

/** npm has the key's name in its title, and the word after it. */
it.each(['config set //own.test/:_authToken=S3cret', 'set //own.test/:_auth S3cret -g'])(
  'npm %s: without the key',
  (line) => {
    expect(npmTitle(`npm ${line}`)).toBe(`npm ${line.slice(0, line.indexOf(' //'))}`);
  },
);

it.each([
  ['http://S3cret@own.test/', 'http://***@own.test/'],
  ['http://joe:a/S3cret@own.test/', 'http://joe:***@own.test/'],
  ['http://own.test:81/@acme/x', 'http://own.test:81/@acme/x'],
])('npm install %s', (typed, shown) => {
  expect(npmTitle(`npm install ${typed}`)).toBe(`npm install ${shown}`);
});

it.each([
  ['(cd a; npm i --//own.test/:_authToken=S3cret) &', '(cd a; npm i ***'],
  ['sh -c npm i --registry http://joe:S3cret@own.test/ x', 'sh -c npm i --registry ***'],
  ['npm_config__auth=S3cret npm i', '***'],
  ['cd a && npm i @acme/x@1 --registry http://own.test/', undefined],
])('a line with an npm in it: %s', (line, shown = line) => {
  expect(npmTitle(line)).toBe(shown);
});

it('another program keeps its command line', () => {
  for (const line of ['node server.js --port 1', 'npmx install', 'curl http://joe:pass@own.test/'])
    expect(npmTitle(line)).toBe(line);
});
