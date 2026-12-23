import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  ASYNC_LOCAL_STORAGE_LOCK,
  ASYNC_LOCAL_STORAGE_OUTPUT,
  ASYNC_LOCAL_STORAGE_PROGRAM,
  PROMPTS_PROGRAM,
} from './fixtures/async-local-storage.ts';
import {
  bootShell,
  expectTerminalContains,
  openShellTerminal,
  runTerminalLine,
  runTerminalLineSettled,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

// ADR-0636, Workbench terminal (COI): packages that keep an `AsyncLocalStorage` store across await.
// The expected output is native Node's, checked in `no-coi/no-coi-async-local-storage.spec.ts`.
test.describe('packages on AsyncLocalStorage', () => {
  test('Inquirer, OpenTelemetry and a request store in Express run in the terminal', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
    test.setTimeout(400_000);
    await bootShell(page);
    await openShellTerminal(page);

    const run = async (line: string, timeout = 60_000) => {
      await runTerminalLineSettled(page, line, timeout);
      expect(await terminalHistoryExitCode(page, line), line).toBe(0);
    };
    const write = (file: string, text: string) => {
      const body = JSON.stringify(text)
        .slice(1, -1)
        .replaceAll('\\"', '"')
        .replaceAll('%', '%%')
        .replaceAll("'", "'\\''");
      return `printf '${body}' > ${file}`;
    };
    const locked = await seedRegistryScenario(page, ASYNC_LOCAL_STORAGE_LOCK, {
      'package-lock.json': 'registry-lock.json',
    });
    await run('rm -rf node_modules package-lock.json');
    const manifest = `tests/registry-locks/${ASYNC_LOCAL_STORAGE_LOCK}/package.json`;
    await run(write('package.json', readFileSync(manifest, 'utf8')));
    await run(write('use.js', ASYNC_LOCAL_STORAGE_PROGRAM));
    if (locked) await run('mv registry-lock.json package-lock.json');
    await run('npm install', 300_000);
    await run('node use.js', 120_000);
    for (const line of ASYNC_LOCAL_STORAGE_OUTPUT.trim().split('\n'))
      await expectTerminalContains(page, line, 10_000);

    await run(write('ask.js', PROMPTS_PROGRAM));
    await runTerminalLine(page, 'node ask.js');
    await expectTerminalContains(page, '? name?', 60_000);
    await page.keyboard.type('bob');
    await page.keyboard.press('Enter');
    await expectTerminalContains(page, '? color?', 10_000);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expectTerminalContains(page, 'ANSWERED bob blue kept', 10_000);
  });
});
