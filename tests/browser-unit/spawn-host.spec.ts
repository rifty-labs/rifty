import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { type Page, expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';
import { PINO_SERVER, SPAWN_HOST } from './fixtures/spawn-host-programs.ts';

// A `spawn` child's Worker is the host's, as a thread's (ADR-0647): it starts, reads and takes a
// signal while its parent is blocked, and is gone with it.

const lines = (text: string): string => text.replaceAll('\r\n', '\n');

function nodeOutput(role: string): { exit: number | null; out: string } {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-spawn-host-'));
  try {
    writeFileSync(join(cwd, 'host.cjs'), SPAWN_HOST);
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ['--no-warnings', 'host.cjs', role],
      {
        cwd,
        encoding: 'utf8',
        input: '',
      },
    );
    return { exit: status, out: stdout + stderr };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function boot(page: Page, files: Readonly<Record<string, string>> = {}): Promise<void> {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'spawn-host',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  for (const [path, text] of Object.entries({ 'host.cjs': SPAWN_HOST, ...files }))
    await writeOwnerFile(page, `/scratch/${path}`, text);
}

const workersReturnTo = (page: Page, idle: number): Promise<void> =>
  // Chromium stops a busy Worker 2 s after terminate().
  expect
    .poll(() => page.workers().length, { timeout: 10_000 })
    .toBe(idle);

test.afterEach(async ({ page }) => closeOwner(page));

// Before: one run in three left its parent's Worker until the page closed (ADR-0548).
const REPEATS = 12;
for (const role of ['killed', 'exits']) {
  test(`no Worker stays after ${role}`, async ({ page }) => {
    test.setTimeout(120_000);
    const node = nodeOutput(role);
    await boot(page);
    const idle = page.workers().length;
    for (let i = 0; i < REPEATS; i += 1) {
      const { exit, out } = await execLine(page, `node host.cjs ${role}`);
      expect({ exit, out: lines(out) }).toEqual(node);
    }
    await workersReturnTo(page, idle);
  });
}

test('no Worker stays after cross-env, which exits in the exit event of a child with threads', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await boot(page, {
    ...registryLockFile('package-lock.json', 'bu-cross-env'),
    'package.json':
      '{"name":"bu-cross-env","private":true,"scripts":{"show":"cross-env SHOWN=yes node show.cjs"},"dependencies":{"cross-env":"10.1.0"}}',
    // As `vite build`: rolldown's threads are alive when it exits.
    'show.cjs': `const { Worker } = require('node:worker_threads');
new Worker('setInterval(() => {}, 1000)', { eval: true }).once('online', () => {
  console.log(process.env.SHOWN);
  process.exit(3);
});`,
  });
  const install = await execLine(page, 'npm install');
  expect(install.exit, install.out).toBe(0);
  const idle = page.workers().length;
  for (let i = 0; i < REPEATS; i += 1) {
    const { exit, out } = await execLine(
      page,
      './node_modules/.bin/cross-env SHOWN=yes node show.cjs',
    );
    expect([exit, lines(out)]).toEqual([3, 'yes\n']);
  }
  const { exit, out } = await execLine(page, 'npm run show');
  expect(exit, out).toBe(3);
  await workersReturnTo(page, idle);
});

test('a pino server that its parent ends after a blocking run of its client has logged every line', async ({
  page,
}) => {
  await boot(page, {
    ...registryLockFile('package-lock.json', 'e2e-pino'),
    'package.json': readFileSync('tests/registry-locks/e2e-pino/package.json', 'utf8'),
    'server.cjs': PINO_SERVER,
  });
  const install = await execLine(page, 'npm install');
  expect(install.exit, install.out).toBe(0);
  for (const stdio of ['pipe', 'inherit']) {
    const { exit, out } = await execLine(page, `node server.cjs run ${stdio}`);
    // Live Node 24.16.0, 3 of 3 runs of each.
    expect([exit, stripVTControlCharacters(lines(out))]).toEqual([
      0,
      `${[0, 1, 2].map((i) => `{"level":30,"msg":"line ${i}"}\n`).join('')}close null SIGTERM\n`,
    ]);
  }
});

const AS_NODE =
  'blocked,deaf,waiting,locks,cuts,suicides,wrapped,gives,joined,leaves,reports,tree'.split(',');
for (const role of AS_NODE) {
  test(`as Node: ${role}`, async ({ page }) => {
    test.setTimeout(120_000);
    const node = nodeOutput(role);
    await boot(page);
    const idle = page.workers().length;
    const { exit, out } = await execLine(page, `node host.cjs ${role}`);
    expect({ exit, out: lines(out) }).toEqual(node);
    await workersReturnTo(page, idle);
  });
}

test('Ctrl-C ends a tree of four', async ({ page }) => {
  await boot(page);
  const idle = page.workers().length;
  const { exit } = await execLineKeys(page, 'node host.cjs live', [{ after: 'up', key: '\x03' }]);
  expect(exit.code).toBe(null);
  await workersReturnTo(page, idle);
});

test('a synchronous child of a child has the terminal: its input and its size', async ({
  page,
}) => {
  await boot(page);
  const { exit, out } = await execLineKeys(page, 'node host.cjs inherits', [
    { after: 'ready', key: 'word\r' },
    { after: 'read word', resize: [91, 30] },
  ]);
  expect(exit.code, out).toBe(0);
  expect(lines(out)).toContain('size 91');
});
