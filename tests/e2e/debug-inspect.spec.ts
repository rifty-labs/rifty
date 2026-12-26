import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  DEBUG_INSPECT_LOCK,
  DEBUG_INSPECT_MAIN,
  DEBUG_INSPECT_OUTPUT,
} from './fixtures/debug-inspect.ts';
import {
  bootShell,
  expectTerminalContains,
  openShellTerminal,
  runTerminalLineSettled,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

// Workbench terminal (COI): ADR-0663.
test('an order printed by debug and console.log reads as in Node', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(400_000);
  await bootShell(page);
  await openShellTerminal(page);

  const run = async (line: string, exitCode = 0, timeout = 60_000) => {
    await runTerminalLineSettled(page, line, timeout);
    expect(await terminalHistoryExitCode(page, line), line).toBe(exitCode);
  };
  const write = (file: string, text: string) => {
    const body = JSON.stringify(text)
      .slice(1, -1)
      .replaceAll('\\"', '"')
      .replaceAll('%', '%%')
      .replaceAll("'", "'\\''");
    return `printf '${body}' > ${file}`;
  };
  const locked = await seedRegistryScenario(page, DEBUG_INSPECT_LOCK, {
    'package-lock.json': 'registry-lock.json',
  });
  await run('rm -rf node_modules package-lock.json');
  const manifest = `tests/registry-locks/${DEBUG_INSPECT_LOCK}/package.json`;
  await run(write('package.json', readFileSync(manifest, 'utf8')));
  await run(write('main.js', DEBUG_INSPECT_MAIN));
  if (locked) await run('mv registry-lock.json package-lock.json');
  await run('npm install', 0, 300_000);
  await run('node main.js', 0, 120_000);
  for (const line of DEBUG_INSPECT_OUTPUT.trim().split('\n'))
    await expectTerminalContains(page, line, 10_000);
});
