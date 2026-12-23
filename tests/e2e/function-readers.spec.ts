import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  FUNCTION_READERS_LOCK,
  FUNCTION_READERS_OUTPUT,
  FUNCTION_READERS_PROGRAM,
} from './fixtures/function-readers.ts';
import {
  bootShell,
  expectTerminalContains,
  openShellTerminal,
  runTerminalLineSettled,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

// ADR-0641, Workbench terminal (COI): packages that read the global `Function` at load. The
// expected output is native Node's, checked in `no-coi/no-coi-function-readers.spec.ts`.
test.describe('packages that read the global Function', () => {
  test('node-fetch, zx, typebox, elysia and puppeteer-core run in the terminal', async ({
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
    const locked = await seedRegistryScenario(page, FUNCTION_READERS_LOCK, {
      'package-lock.json': 'registry-lock.json',
    });
    await run('rm -rf node_modules package-lock.json');
    const manifest = `tests/registry-locks/${FUNCTION_READERS_LOCK}/package.json`;
    await run(write('package.json', readFileSync(manifest, 'utf8')));
    await run(write('use.js', FUNCTION_READERS_PROGRAM));
    if (locked) await run('mv registry-lock.json package-lock.json');
    await run('npm install', 300_000);
    await run('node use.js', 120_000);
    for (const line of FUNCTION_READERS_OUTPUT.trim().split('\n'))
      await expectTerminalContains(page, line, 10_000);
  });
});
