import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  CALLSITES_FILES,
  CALLSITES_LOCK,
  CALLSITES_OUTPUT,
  JITI_LINE,
  LOG_LINES,
} from './fixtures/callsites.ts';
import {
  bootShell,
  expectTerminalContains,
  openShellTerminal,
  runTerminalLineSettled,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

// ADR-0638, Workbench terminal (COI). The expected output is native Node's, checked in
// `no-coi/no-coi-callsites.spec.ts`.
test('callsites, get-caller-file, import-fresh, depd and pino transports find the calling module; jiti loads TypeScript', async ({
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
  const locked = await seedRegistryScenario(page, CALLSITES_LOCK, {
    'package-lock.json': 'registry-lock.json',
  });
  await run('rm -rf node_modules package-lock.json');
  await run('mkdir -p lib');
  const manifest = `tests/registry-locks/${CALLSITES_LOCK}/package.json`;
  await run(write('package.json', readFileSync(manifest, 'utf8')));
  for (const [file, text] of Object.entries(CALLSITES_FILES)) await run(write(file, text));
  if (locked) await run('mv registry-lock.json package-lock.json');
  await run('npm install', 0, 300_000);
  await run('node main.js', 0, 120_000);
  await run('node log.js', 0, 120_000);
  await run('npx jiti app.ts x', 0, 120_000);
  for (const line of [...CALLSITES_OUTPUT.trim().split('\n'), ...LOG_LINES, JITI_LINE])
    await expectTerminalContains(page, line, 10_000);
});
