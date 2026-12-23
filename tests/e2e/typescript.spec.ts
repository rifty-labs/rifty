import { cpSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Page, type TestInfo, expect, test } from '@playwright/test';
import {
  type NativeRun,
  hostReport,
  inNodeProject,
  native,
  nativeReport,
  nativeTypeScriptRuns,
  typeScriptFailures,
  typeScriptFiles,
  typeScriptLines,
  typeScriptPrograms,
  typeScriptThread,
} from '../fixtures/typescript-programs.ts';
import { registryLock } from '../registry-locks/locks.ts';
import {
  bootShell,
  openShellTerminal,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

/** `node` runs TypeScript as Node 24 does (ADR-0643), from the terminal, beside real Node. */

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url));
const LOCK = path('../registry-locks/e2e-typescript-hooks');
const HOOKS = path('../fixtures/typescript-hooks');

async function seed(page: Page, testInfo: TestInfo, content: Record<string, string>) {
  const file = testInfo.outputPath('files.json');
  writeFileSync(file, JSON.stringify(content));
  const line = `node -e "fetch('${new URL(page.url()).origin}/@fs${file}').then((r)=>r.json()).then((files)=>{const fs=require('fs');for(const f in files){fs.mkdirSync(require('path').dirname(f),{recursive:true});fs.writeFileSync(f,files[f])}console.log('SEEDED')})"`;
  await runTerminalLineSettled(page, line, 60_000);
  expect(await terminalHistoryExitCode(page, line)).toBe(0);
}

/** What the terminal shows for `line`, without its wrapping. */
async function shown(page: Page, line: string): Promise<{ text: string; code: number | null }> {
  await runTerminalLineSettled(page, line, 120_000);
  const buffer = await terminalBuffer(page);
  const text = buffer.slice(buffer.lastIndexOf(`> ${line}`) + line.length + 2);
  return { text, code: await terminalHistoryExitCode(page, line) };
}
const dense = (text: string) => text.replaceAll(/\s+/gu, '');

test('node runs .ts files, an import and a require of one as Node 24; a refusal names the line', async ({
  page,
  browserName,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(180_000);
  const requests: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().endsWith('/amaro.wasm')) requests.push(request.url());
  });
  await bootShell(page);
  await openShellTerminal(page);
  await seed(page, testInfo, { ...typeScriptFiles, ...typeScriptFailures });
  expect(requests).toEqual([]);
  const expected = nativeTypeScriptRuns();
  for (const name of [...typeScriptPrograms, typeScriptThread]) {
    const node = expected.get(name);
    expect(node, name).toMatchObject({ status: 0 });
    const before = requests.length;
    const { text, code } = await shown(page, `node ${name}`);
    expect(dense(text), name).toContain(dense(node?.stdout as string));
    expect(code, name).toBe(0);
    // A thread has a realm of its own.
    expect(requests.length, name).toBe(before + (name === typeScriptThread ? 2 : 1));
  }
  for (const line of typeScriptLines) {
    const node = expected.get(line);
    expect(node, line).toMatchObject({ status: 0 });
    const { text, code } = await shown(page, line);
    expect(dense(text), line).toContain(dense(node?.stdout as string));
    expect(code, line).toBe(0);
  }
  for (const name of Object.keys(typeScriptFailures)) {
    const node = expected.get(name);
    expect(node, name).toMatchObject({ status: 1, stdout: '' });
    const { text, code } = await shown(page, `node ${name}`);
    expect(dense(hostReport(text)), name).toContain(dense(nativeReport(node as NativeRun)));
    expect(code, name).toBe(1);
  }
});

test('ts-node and @babel/register compile a .ts themselves: an enum Node would refuse runs', async ({
  page,
  baseURL,
  browserName,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(300_000);
  const names = [
    'app.ts',
    'part.ts',
    'tsconfig.json',
    'babel.config.json',
    'babel-register.cjs',
    'ts-node-register.cjs',
  ];
  const lines = ['npx ts-node app.ts', 'node ts-node-register.cjs', 'node babel-register.cjs'];
  inNodeProject({}, (dir) => {
    cpSync(HOOKS, dir, { recursive: true });
    cpSync(join(LOCK, 'package.json'), join(dir, 'package.json'));
    const locked = registryLock('e2e-typescript-hooks') !== undefined;
    if (locked) cpSync(LOCK, dir, { recursive: true });
    const flags = ['--ignore-scripts', '--no-audit', '--no-fund'];
    const npm = native(dir, [
      'npm',
      locked ? 'ci' : 'install',
      ...flags,
      ...(locked ? ['--registry', `${baseURL}/npm-registry/`] : []),
    ]);
    expect(npm.status, npm.stderr).toBe(0);
    for (const line of lines)
      expect(native(dir, line.split(' ')), line).toMatchObject({
        status: 0,
        stdout: 'lowered by the hook 2 app.ts\n',
      });
    expect(native(dir, [process.execPath, 'app.ts']).status).toBe(1);
  });
  await bootShell(page);
  await openShellTerminal(page);
  await seed(page, testInfo, {
    'package.json': readFileSync(join(LOCK, 'package.json'), 'utf8'),
    ...Object.fromEntries(names.map((name) => [name, readFileSync(join(HOOKS, name), 'utf8')])),
  });
  await seedRegistryScenario(page, 'e2e-typescript-hooks');
  await runTerminalLineSettled(page, 'npm install', 180_000);
  for (const line of lines) {
    const { text, code } = await shown(page, line);
    expect.soft(text, line).toContain('lowered by the hook 2 app.ts');
    expect.soft(code, line).toBe(0);
  }
});

const TSX = path('../fixtures/tsx-api');
const TSX_LOCK = path('../registry-locks/e2e-tsx');
// Live Node 24.16.0 with the same tsx. Not run here: rifty's lock has no esbuild binary for the host.
const TSX_RUNS = {
  'node run.mjs': [
    'tsImport 42',
    'before ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX',
    'register box red 16 [3,"cjs",false,"undefined"]',
    'after ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX',
  ],
  'node run.cjs': ['require 42', 'hooked red'],
};

test("tsx's API runs TypeScript Node refuses, through module.registerHooks()", async ({
  page,
  browserName,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(240_000);
  await bootShell(page);
  await openShellTerminal(page);
  const names = readdirSync(TSX, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(TSX, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
  await seed(page, testInfo, {
    'package.json': readFileSync(join(TSX_LOCK, 'package.json'), 'utf8'),
    ...Object.fromEntries(names.map((name) => [name, readFileSync(join(TSX, name), 'utf8')])),
  });
  await seedRegistryScenario(page, 'e2e-tsx');
  await runTerminalLineSettled(page, 'npm install', 180_000);
  for (const [line, expected] of Object.entries(TSX_RUNS)) {
    const { text, code } = await shown(page, line);
    expect.soft(dense(text), `${line}\n${text}`).toContain(dense(expected.join('')));
    expect.soft(code, line).toBe(0);
  }
});
