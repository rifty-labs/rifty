import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  expectTerminalContains,
  expectViteDevServerReady,
  openShellTerminal,
  runTerminalLine,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

// Node 24.16.0 on a Linux PTY, clean HOME: both commands show the same consola
// prompt. n + Enter saves the refusal. The update check is unrelated network I/O.
for (const [scenario, line, result] of [
  ['e2e-nuxt-consent', 'npm run consent', 'Nuxt telemetry is disabled'],
  ['e2e-nuxt-prepare', 'NUXT_IGNORE_UPDATE_CHECK=1 npm run setup', 'Types generated in .nuxt'],
] as const) {
  test(`${line} takes the Nuxt telemetry answer on the inherited terminal`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Workbench terminal requires COI');
    test.setTimeout(360_000);
    await bootProjectFiles(page);
    await expectViteDevServerReady(page, 5174, 90_000);
    await openShellTerminal(page);
    if (scenario === 'e2e-nuxt-consent') {
      const check = `node -e "const s=process.stdout;if(s._handle && s._handle.setBlocking)s._handle.setBlocking(true);console.log(['stdio-check',typeof s._handle,'_handle' in s,typeof s.bytesWritten,typeof require('util').inspect(s)].join(' '))"`;
      await runTerminalLineSettled(page, check);
      await expectTerminalContains(page, 'stdio-check undefined false undefined string');
    }
    await runTerminalLineSettled(page, 'mkdir app && cd app');
    const locked = await seedRegistryScenario(page, scenario, {
      'package.json': 'package.json',
      'package-lock.json': 'package-lock.json',
    });
    if (!locked) {
      const manifest = readFileSync(
        new URL(`../registry-locks/${scenario}/package.json`, import.meta.url),
        'utf8',
      );
      await runTerminalLineSettled(
        page,
        `echo '${JSON.stringify(JSON.parse(manifest))}' > package.json`,
      );
    }
    const install = 'npm install --no-audit --no-fund';
    await runTerminalLineSettled(page, install, 180_000);
    expect(await terminalHistoryExitCode(page, install), await terminalBuffer(page)).toBe(0);
    if (scenario === 'e2e-nuxt-consent') {
      // Only stdin is the terminal: std-env's isMinimal skips the question, nothing is saved.
      const piped = `${line} 2>&1 | cat`;
      await runTerminalLineSettled(page, piped, 60_000);
      await expectTerminalContains(page, 'Nuxt telemetry is enabled on your machine.');
      expect(await terminalHistoryExitCode(page, piped), await terminalBuffer(page)).toBe(0);
      expect(await terminalBuffer(page)).not.toContain('Are you interested in participating?');
    }
    await runTerminalLine(page, line);
    await expectTerminalContains(page, 'Are you interested in participating?', 60_000);
    await page.locator('.rf-terminal-slot[data-active="true"] [data-testid="terminal"]').click();
    await page.keyboard.press('n');
    await page.keyboard.press('Enter');
    await expectTerminalContains(page, result, 60_000);
    await expect(page.locator('.rf-terminal-tab[data-active="true"]')).toHaveAttribute(
      'data-running',
      'false',
      { timeout: 30_000 },
    );
    expect(await terminalHistoryExitCode(page, line), await terminalBuffer(page)).toBe(0);
    expect(await terminalBuffer(page)).toMatch(/✔\s+Are you interested in participating\?\s+No/u);
    await runTerminalLineSettled(page, 'cat "$HOME/.nuxtrc"');
    await expectTerminalContains(page, 'telemetry.enabled=false');
  });
}
