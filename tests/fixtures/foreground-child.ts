import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { type Page, expect } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';

const project = new URL('../registry-locks/bu-foreground-child/', import.meta.url);
export const origin = new URL(registryUpstream({})).origin;
export const npmImageUrl = '/assets/npm.bin';
export const files = {
  'package.json': readFileSync(new URL('package.json', project), 'utf8'),
  'package-lock.json': readFileSync(new URL('package-lock.json', project), 'utf8'),
  '.npmrc': 'progress=false\nupdate-notifier=false\naudit=false\nfund=false\n',
  'a.js': "console.log('ran a.js')",
  'test/a.cjs': "it('loads', () => require('../a.js'))",
  'unit/a.test.cjs': "require('node:test')('loads', () => require('../a.js'))",
  'coverage.env': 'NODE_V8_COVERAGE=private-dir',
  'written.cjs': `
const fs = require('node:fs')
const written = fs.readdirSync('private-dir').map((name) => JSON.parse(fs.readFileSync('private-dir/' + name, 'utf8')))
const [{ url, functions }] = written.map(({ result }) => result.find(({ url }) => url.endsWith('/a.js')))
console.log(written.length, url.split('/').pop(), functions[0].ranges[0].count)
`,
  'fg.cjs': "require('foreground-child').foregroundChild(process.execPath, ['a.js'])",
  'limits.cjs': `
const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const fd = fs.openSync('a.js', 'r')
for (const start of [spawn, spawnSync]) {
  for (const stdio of [[1,2,0], ['ignore',0,2], [fd,1,2], [0,fd,2], [0,1,2,1]]) {
    try { start(process.execPath, ['a.js'], { stdio }) }
    catch (e) { console.log(e.feature) }
  }
}
fs.closeSync(fd)
try { spawn(process.execPath, ['a.js'], { stdio: [0,fd,2] }) }
catch (e) { console.log(e.feature) }
`,
  'coverage.cjs': `
const cp = require('node:child_process')
const env = { ...process.env, NODE_V8_COVERAGE: 'private-dir' }
// Node orders no output of children running at once: exec's line waits for the other two.
const closed = []
for (const start of [
  () => cp.spawn(process.execPath, ['a.js'], { env, stdio: 'inherit' }),
  () => cp.fork('a.js', { env })
]) {
  try { const child = start(); closed.push(new Promise((r) => child.on('close', r))) }
  catch (e) { console.log(e.name, e.feature) }
}
cp.exec('node a.js', { env }, async (error, stdout, stderr) => {
  await Promise.all(closed)
  console.log('exec', !!error, stdout.length, stderr.includes('NODE_V8_COVERAGE'))
})
`,
};

export async function serveImage(page: Page) {
  const body = buildNpmImage();
  await page.context().route('**/assets/npm.bin', (r) => r.fulfill({ body }));
}

export const commands = [
  'npm ci',
  'node fg.cjs',
  'npx c8 node a.js',
  'npm test',
  'npx c8 node --test unit/a.test.cjs',
  'node coverage.cjs',
  'NODE_V8_COVERAGE=private-dir node a.js',
  'node written.cjs',
  'node --env-file=coverage.env a.js',
  'NODE_V8_COVERAGE= node a.js',
  'node limits.cjs',
];

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

// Node v24.16.0's, colours aside.
const TABLE = `----------|---------|----------|---------|---------|-------------------
File      | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s 
----------|---------|----------|---------|---------|-------------------
All files |     100 |      100 |     100 |     100 |                   
 a.js     |     100 |      100 |     100 |     100 |                   
----------|---------|----------|---------|---------|-------------------
`;
const plain = (text = '') => stripVTControlCharacters(text).replaceAll('\r\n', '\n');

export function checkRuns([
  install,
  fg,
  c8,
  test,
  nodeTest,
  children,
  direct,
  written,
  envFile,
  empty,
  limits,
]: Result[]) {
  expect(install?.code, install?.stderr).toBe(0);
  expect.soft(fg).toMatchObject({ code: 0, stdout: 'ran a.js\n', stderr: '' });
  expect.soft(c8?.code, c8?.stderr).toBe(0);
  expect.soft(plain(c8?.stdout)).toBe(`ran a.js\n${TABLE}`);
  expect.soft(test?.code, test?.stderr).toBe(0);
  expect.soft(plain(test?.stdout)).toMatch(/ran a\.js\n[\s\S]*1 passing/);
  expect.soft(plain(test?.stdout).slice(-TABLE.length)).toBe(TABLE);
  expect.soft(nodeTest?.code, nodeTest?.stderr).toBe(0);
  expect.soft(plain(nodeTest?.stdout).slice(-TABLE.length)).toBe(TABLE);
  expect.soft(children?.code, children?.stderr).toBe(0);
  expect.soft(plain(children?.stdout)).toBe('ran a.js\nran a.js\nexec false 9 false\n');
  // Of the three children and the program itself.
  expect.soft(direct).toMatchObject({ code: 0, stdout: 'ran a.js\n', stderr: '' });
  expect.soft(plain(written?.stdout)).toBe('4 a.js 1\n');
  expect.soft(limits).toMatchObject({ code: 0, stdout: 'child_process.spawn.stdio\n'.repeat(11) });
  // Node v24.16.0 runs both and writes no coverage.
  for (const run of [empty, envFile])
    expect.soft(run).toMatchObject({ code: 0, stdout: 'ran a.js\n', stderr: '' });
}
