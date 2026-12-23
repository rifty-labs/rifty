import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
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
const KEYS = '../../packages/runtime-js/tests/fixtures/node-crypto/test/fixtures/keys';
const FILES = [
  path('../registry-locks/e2e-jwt-login/package.json'),
  path('../fixtures/jwt-login/server.mjs'),
  path(`${KEYS}/rsa_private_2048.pem`),
  path(`${KEYS}/ec_p256_private.pem`),
];

/** The same files under real Node and npm. */
function nodeOutput(registry: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-jwt-login-'));
  try {
    for (const file of FILES) copyFileSync(file, join(dir, basename(file)));
    const locked = registryLock('e2e-jwt-login') !== undefined;
    if (locked) cpSync(path('../registry-locks/e2e-jwt-login'), dir, { recursive: true });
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

test('npm-installed express, jsonwebtoken and jose serve a sign-in from the terminal, as Node', async ({
  page,
  baseURL,
  browserName,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(300_000);
  const expected = nodeOutput(`${baseURL}/npm-registry/`);
  expect(expected.split('\n').length).toBeGreaterThan(14);
  const requests: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().includes('node-crypto.wasm')) requests.push(request.url());
  });

  await bootShell(page);
  await openShellTerminal(page);
  // Vite serves JSON as it is; a module it would transform, a `.pem` it refuses.
  const seedFile = testInfo.outputPath('files.json');
  writeFileSync(
    seedFile,
    JSON.stringify(Object.fromEntries(FILES.map((f) => [basename(f), readFileSync(f, 'utf8')]))),
  );
  const seed = `node -e "fetch('${new URL(page.url()).origin}/@fs${seedFile}').then((r)=>r.json()).then((files)=>{for(const f in files)require('fs').writeFileSync(f,files[f]);console.log('SEEDED')})"`;
  await runTerminalLineSettled(page, seed, 60_000);
  expect(await terminalHistoryExitCode(page, seed)).toBe(0);
  await seedRegistryScenario(page, 'e2e-jwt-login');
  await runTerminalLineSettled(page, 'npm install', 180_000);
  await expectTerminalContains(page, 'npm: + jsonwebtoken@', 10_000);
  // Hashes and a string-keyed HMAC are the base runtime's: nothing is fetched for them.
  const hash = `node -p "require('crypto').createHmac('sha256','k').update('a').digest('hex')"`;
  await runTerminalLineSettled(page, hash, 60_000);
  expect(requests).toEqual([]);

  const line = 'node server.mjs';
  await runTerminalLineSettled(page, line, 120_000);
  const buffer = await terminalBuffer(page);
  const output = buffer.slice(buffer.lastIndexOf(`> ${line}`) + line.length + 2);
  // The terminal wraps a token at its width.
  expect(output.replaceAll(/\s+/gu, '')).toContain(expected.replaceAll(/\s+/gu, ''));
  expect(await terminalHistoryExitCode(page, line)).toBe(0);
  expect(requests.length).toBe(1);
});
