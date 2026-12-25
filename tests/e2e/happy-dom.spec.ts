import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { HAPPY_DOM_LOCK, HAPPY_DOM_MAIN, HAPPY_DOM_OUTPUT } from './fixtures/happy-dom.ts';
import {
  bootShell,
  expectTerminalContains,
  openShellTerminal,
  runTerminalLineSettled,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

// Workbench terminal (COI), on the default vm engine and on QuickJS.
test('happy-dom builds a window and its document in a script', async ({ page, browserName }) => {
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
  const locked = await seedRegistryScenario(page, HAPPY_DOM_LOCK, {
    'package-lock.json': 'registry-lock.json',
  });
  await run('rm -rf node_modules package-lock.json');
  const manifest = `tests/registry-locks/${HAPPY_DOM_LOCK}/package.json`;
  await run(write('package.json', readFileSync(manifest, 'utf8')));
  await run(write('main.js', HAPPY_DOM_MAIN));
  if (locked) await run('mv registry-lock.json package-lock.json');
  await run('npm install', 0, 300_000);
  await run('node main.js', 0, 120_000);
  for (const line of HAPPY_DOM_OUTPUT.trim().split('\n'))
    await expectTerminalContains(page, line, 10_000);
  await run('node main.js > host.txt', 0, 120_000);
  await run('__RIFTY_VM_ENGINE=quickjs node main.js > quickjs.txt', 0, 120_000);
  await run(
    `node -e "const read = require('fs').readFileSync; process.exit(read('host.txt', 'utf8') === read('quickjs.txt', 'utf8') ? 0 : 1)"`,
  );
});
