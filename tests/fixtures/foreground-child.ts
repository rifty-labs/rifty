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
  'coverage.env': 'NODE_V8_COVERAGE=private-dir',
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
for (const start of [
  () => cp.spawn(process.execPath, ['a.js'], { env, stdio: 'inherit' }),
  () => cp.fork('a.js', { env })
]) {
  try { start() } catch (e) { console.log(e.name, e.feature) }
}
cp.exec('node a.js', { env }, (error, stdout, stderr) => {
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
  'node coverage.cjs',
  'NODE_V8_COVERAGE=private-dir node a.js',
  'NODE_V8_COVERAGE= node a.js',
  'node --env-file=coverage.env a.js',
  'node limits.cjs',
];

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

// Node v24.16.0: foreground-child prints the child's output, c8 and c8 mocha both report
// a.js at 100%. Without V8 coverage a successful empty report would be misleading.
export function checkRuns([
  install,
  fg,
  c8,
  test,
  children,
  direct,
  empty,
  envFile,
  limits,
]: Result[]) {
  expect(install?.code, install?.stderr).toBe(0);
  expect.soft(fg).toMatchObject({ code: 0, stdout: 'ran a.js\n', stderr: '' });
  for (const run of [c8, test, direct]) {
    expect.soft(run?.code).toBe(1);
    expect.soft(run?.stdout).not.toMatch(/ran a.js|All files/);
    const error = stripVTControlCharacters(run?.stderr ?? '').trim();
    expect
      .soft(error)
      .toMatch(/^(NotImplementedError|node): Not implemented: NODE_V8_COVERAGE .*without c8.*$/);
    expect.soft(error).not.toContain('private-dir');
  }
  expect
    .soft(stripVTControlCharacters(children?.stdout ?? ''))
    .toBe(`${'NotImplementedError NODE_V8_COVERAGE\n'.repeat(2)}exec true 0 true\n`);
  expect.soft(limits).toMatchObject({ code: 0, stdout: 'child_process.spawn.stdio\n'.repeat(11) });
  // Node v24.16.0 runs both and writes no coverage.
  for (const run of [empty, envFile])
    expect.soft(run).toMatchObject({ code: 0, stdout: 'ran a.js\n', stderr: '' });
}
