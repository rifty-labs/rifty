import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Page, expect, test } from '@playwright/test';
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
import { seedFiles } from './helpers/seed-files.ts';

/** `node` runs TypeScript as Node 24 does (ADR-0680), from the terminal, beside real Node. */

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const LOCK = path('../registry-locks/e2e-typescript-hooks');
const HOOKS = path('../fixtures/typescript-hooks');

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
  await seedFiles(page, testInfo, { ...typeScriptFiles, ...typeScriptFailures });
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

test('ts-node and @babel/register compile a .ts or an ES module main themselves, before Node reads it', async ({
  page,
  baseURL,
  browserName,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(300_000);
  const names = [
    'app.ts',
    'assert-line.ts',
    'main.js',
    'part.ts',
    'tsconfig.json',
    'babel.config.json',
    'babel-register.cjs',
    'ts-node-register.cjs',
  ];
  const lines = [
    'npx ts-node app.ts',
    'node -r ts-node/register app.ts',
    'node ts-node-register.cjs',
    'node babel-register.cjs',
    // Its `import` is Babel's to lower: Node asks the hook before it looks for ES module syntax.
    'node -r ./babel-register.cjs main.js',
  ];
  // `assert(x)` quotes the text that ran: what each hook compiled.
  const quotes = [
    'npx ts-node assert-line.ts',
    'node -r ts-node/register assert-line.ts',
    'node -r ./babel-register.cjs assert-line.ts',
  ];
  const quoted = new Map<string, string>();
  const printed = (line: string) =>
    `lowered by the hook 2 ${line.endsWith('main.js') ? 'main.js true' : 'app.ts'}`;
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
    for (const line of quotes) {
      const run = native(dir, line.split(' '));
      expect(run, line).toMatchObject({ status: 0 });
      expect(run.stdout, line).toContain('(config.port');
      quoted.set(line, run.stdout);
    }
    for (const line of lines)
      expect(native(dir, line.split(' ')), line).toMatchObject({
        status: 0,
        stdout: `${printed(line)}\n`,
      });
    expect(native(dir, [process.execPath, 'app.ts']).status).toBe(1);
  });
  await bootShell(page);
  await openShellTerminal(page);
  await seedFiles(page, testInfo, {
    'package.json': readFileSync(join(LOCK, 'package.json'), 'utf8'),
    ...Object.fromEntries(names.map((name) => [name, readFileSync(join(HOOKS, name), 'utf8')])),
  });
  await seedRegistryScenario(page, 'e2e-typescript-hooks');
  await runTerminalLineSettled(page, 'npm install', 180_000);
  for (const line of lines) {
    const { text, code } = await shown(page, line);
    expect.soft(text, line).toContain(printed(line));
    expect.soft(code, line).toBe(0);
  }
  for (const line of quotes) {
    const { text, code } = await shown(page, line);
    expect.soft(text.replaceAll('\r', ''), line).toContain((quoted.get(line) ?? '').trim());
    expect.soft(code, line).toBe(0);
  }
});
