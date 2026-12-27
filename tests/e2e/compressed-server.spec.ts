import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { outsideOrigin } from '../outside-origin.ts';
import { registryLock } from '../registry-locks/locks.ts';
import {
  bootShell,
  expectTerminalContains,
  openShellTerminal,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const LOCK = path('../registry-locks/e2e-compressed-server');
const FILES = [join(LOCK, 'package.json'), path('../fixtures/compressed-server/server.mjs')];

/** The same files under real Node and npm. */
function nodeOutput(registry: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-compressed-server-'));
  try {
    for (const file of FILES) copyFileSync(file, join(dir, basename(file)));
    const locked = registryLock('e2e-compressed-server') !== undefined;
    if (locked) cpSync(LOCK, dir, { recursive: true });
    const install = [locked ? 'ci' : 'install', '--ignore-scripts', '--no-audit', '--no-fund'];
    const npm = spawnSync('npm', locked ? [...install, '--registry', registry] : install, {
      cwd: dir,
      encoding: 'utf8',
      timeout: 120_000,
    });
    expect(npm.status, npm.stderr).toBe(0);
    const node = spawnSync(process.execPath, ['server.mjs'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, FORCE_COLOR: '0' }, // Playwright's workers set it
      timeout: 30_000,
    });
    expect(node.status, node.stderr).toBe(0);
    return node.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('npm-installed express and compression answer from the terminal as Node, a child and a thread compress', async ({
  page,
  baseURL,
  browserName,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(300_000);
  const expected = nodeOutput(`${baseURL}/npm-registry/`);
  expect(expected.split('\n').length).toBe(16);
  const requests: string[] = [];
  const brotliRequests: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().endsWith('/zlib.wasm')) requests.push(request.url());
    if (request.url().endsWith('/brotli.wasm')) brotliRequests.push(request.url());
  });

  await bootShell(page);
  await openShellTerminal(page);
  const seedFile = testInfo.outputPath('files.json');
  writeFileSync(
    seedFile,
    JSON.stringify(Object.fromEntries(FILES.map((f) => [basename(f), readFileSync(f, 'utf8')]))),
  );
  const seed = `node -e "fetch('${outsideOrigin(new URL(page.url()).origin)}/@fs${seedFile}').then((r)=>r.json()).then((files)=>{for(const f in files)require('fs').writeFileSync(f,files[f]);console.log('SEEDED')})"`;
  await runTerminalLineSettled(page, seed, 60_000);
  expect(await terminalHistoryExitCode(page, seed)).toBe(0);
  await seedRegistryScenario(page, 'e2e-compressed-server');
  await runTerminalLineSettled(page, 'npm install', 180_000);
  await expectTerminalContains(page, 'npm: + compression@', 10_000);
  // The Workbench's own first use: git deflates the project's first commit.
  const before = requests.length;
  // Asking for the module, its constants and a stream object reads no file (ADR-0640).
  const load = `node -p "const z=require('zlib');z.createGzip();z.constants.Z_FINISH"`;
  await runTerminalLineSettled(page, load, 60_000);
  expect(await terminalHistoryExitCode(page, load)).toBe(0);
  expect(requests.length).toBe(before);
  expect(brotliRequests).toEqual([]);

  const line = 'node server.mjs';
  await runTerminalLineSettled(page, line, 120_000);
  const buffer = await terminalBuffer(page);
  const output = buffer.slice(buffer.lastIndexOf(`> ${line}`) + line.length + 2);
  // The terminal wraps a line at its width.
  expect(output.replaceAll(/\s+/gu, '')).toContain(expected.replaceAll(/\s+/gu, ''));
  expect(await terminalHistoryExitCode(page, line)).toBe(0);
  // The server, its child process and its worker thread: a realm each.
  expect(requests.length).toBe(before + 3);
  expect(brotliRequests.length).toBe(1); // the server alone uses Brotli
});
