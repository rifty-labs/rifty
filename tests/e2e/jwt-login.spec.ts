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
  runTerminalLine,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const KEYS = '../../packages/runtime-js/tests/fixtures/node-crypto/test/fixtures/keys';
/** `files[0]` is the program. */
const LOGINS = [
  {
    name: 'npm-installed express, jsonwebtoken and jose serve a sign-in',
    scenario: 'e2e-jwt-login',
    files: [
      path('../fixtures/jwt-login/server.mjs'),
      path(`${KEYS}/rsa_private_2048.pem`),
      path(`${KEYS}/ec_p256_private.pem`),
    ],
    installed: 'npm: + jsonwebtoken@',
    lines: 14,
  },
  {
    name: 'npm-installed passport-local, @hapi/iron and jose 4 hash passwords and seal a session',
    scenario: 'e2e-password-login',
    files: [path('../fixtures/password-login/server.mjs')],
    installed: 'npm: + passport-local@',
    lines: 11,
  },
  {
    name: 'npm-installed web-push, ssri and object-hash seal a push message and checksum uploads',
    scenario: 'e2e-push-uploads',
    files: [path('../fixtures/push-uploads/server.mjs')],
    installed: 'npm: + web-push@',
    lines: 10,
  },
  {
    name: 'npm-installed jose 4, 5 and 6 and openpgp 6 read what each other and Node encrypted to a key',
    scenario: 'e2e-encrypted-tokens',
    files: [
      path('../fixtures/encrypted-tokens/seal.mjs'),
      path('../fixtures/encrypted-tokens/sealed.json'),
      path(`${KEYS}/rsa_private_2048.pem`),
      path(`${KEYS}/ec_p256_private.pem`),
      path(`${KEYS}/x25519_private.pem`),
    ],
    installed: 'npm: + openpgp@',
    lines: 16,
  },
];

/** The same files under real Node and npm. */
function nodeOutput(registry: string, scenario: string, files: string[], main: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-login-'));
  try {
    for (const file of files) copyFileSync(file, join(dir, basename(file)));
    const locked = registryLock(scenario) !== undefined;
    if (locked) cpSync(path(`../registry-locks/${scenario}`), dir, { recursive: true });
    const install = [locked ? 'ci' : 'install', '--ignore-scripts', '--no-audit', '--no-fund'];
    const npm = spawnSync('npm', locked ? [...install, '--registry', registry] : install, {
      cwd: dir,
      encoding: 'utf8',
      timeout: 120_000,
    });
    expect(npm.status, npm.stderr).toBe(0);
    const node = spawnSync(process.execPath, [main], {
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

for (const { name, scenario, files: sources, installed, lines } of LOGINS)
  test(`${name} from the terminal, as Node`, async ({ page, baseURL, browserName }, testInfo) => {
    test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
    test.setTimeout(300_000);
    const main = basename(sources[0]!);
    const files = [path(`../registry-locks/${scenario}/package.json`), ...sources];
    const expected = nodeOutput(`${baseURL}/npm-registry/`, scenario, files, main);
    expect(expected.split('\n').length).toBeGreaterThan(lines);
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
      JSON.stringify(Object.fromEntries(files.map((f) => [basename(f), readFileSync(f, 'utf8')]))),
    );
    const seed = `node -e "fetch('${outsideOrigin(new URL(page.url()).origin)}/@fs${seedFile}').then((r)=>r.json()).then((files)=>{for(const f in files)require('fs').writeFileSync(f,files[f]);console.log('SEEDED')})"`;
    await runTerminalLineSettled(page, seed, 60_000);
    expect(await terminalHistoryExitCode(page, seed)).toBe(0);
    await seedRegistryScenario(page, scenario);
    await runTerminalLineSettled(page, 'npm install', 180_000);
    await expectTerminalContains(page, installed, 10_000);
    // Hashes and a string-keyed HMAC are the base runtime's: nothing is fetched for them.
    const hash = `node -p "require('crypto').createHmac('sha256','k').update('a').digest('hex')"`;
    await runTerminalLineSettled(page, hash, 60_000);
    expect(requests).toEqual([]);

    const line = `node ${main}`;
    await runTerminalLineSettled(page, line, 120_000);
    const buffer = await terminalBuffer(page);
    const output = buffer.slice(buffer.lastIndexOf(`> ${line}`) + line.length + 2);
    // The terminal wraps a token at its width.
    expect(output.replaceAll(/\s+/gu, '')).toContain(expected.replaceAll(/\s+/gu, ''));
    expect(await terminalHistoryExitCode(page, line)).toBe(0);
    expect(requests.length).toBe(1);
  });

// A generation holds the program's thread for seconds: what ends the program is outside that thread.
test('Ctrl+C and kill() end a program in the middle of a 4096-bit RSA key generation', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(120_000);
  const files = {
    'busy.cjs': `const { generateKeyPairSync } = require("node:crypto");
const make = (modulusLength) => generateKeyPairSync("rsa", { modulusLength });
make(1024);
for (;;) { console.log("busy"); make(4096); }`,
    'parent.cjs': `const child = require("node:child_process").spawn("node", ["busy.cjs"]);
child.stdout.on("data", () => child.kill());
child.on("close", (code, signal) => console.log("closed", code, signal));`,
  };
  await bootShell(page);
  await openShellTerminal(page);
  for (const [name, source] of Object.entries(files))
    await runTerminalLineSettled(page, `echo '${source.replaceAll('\n', ' ')}' > ${name}`);

  await runTerminalLineSettled(page, 'node parent.cjs', 60_000);
  await expectTerminalContains(page, 'closed null SIGTERM', 10_000);

  const line = 'node busy.cjs';
  await runTerminalLine(page, line);
  await expect.poll(() => terminalBuffer(page), { timeout: 30_000 }).toMatch(/^busy$/mu);
  await page.keyboard.press('Control+c');
  await expect(page.locator('.rf-terminal-tab[data-active="true"]')).toHaveAttribute(
    'data-running',
    'false',
    { timeout: 10_000 },
  );
  expect(await terminalHistoryExitCode(page, line)).toBe(130);
});
