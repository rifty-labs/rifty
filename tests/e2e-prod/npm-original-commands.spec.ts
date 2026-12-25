import { expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  expectViteDevServerReady,
  openShellTerminal,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from '../e2e/helpers/playground.ts';

/**
 * PROD-build acceptance (ADR-0650): the Playground serves the npm image from `dist`, the first npm
 * command rifty's npm does not have fetches it, and a program's `npm run` loads rifty's script
 * runner, a lazy chunk of the node-entry bundle.
 */
test('production build — a program runs npm scripts, and the first other npm command fetches npm', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(300_000);
  const images: number[] = [];
  page.context().on('response', (response) => {
    if (new URL(response.url()).pathname === '/assets/npm-11.21.3.bin')
      images.push(response.status());
  });
  await bootProjectFiles(page);
  await expectViteDevServerReady(page, 5173, 120_000);
  await openShellTerminal(page);
  await runTerminalLineSettled(page, 'mkdir child');
  await runTerminalLineSettled(
    page,
    `echo '{"name":"child","version":"1.2.3","scripts":{"hello":"echo from-script"}}' > child/package.json`,
  );
  await runTerminalLineSettled(
    page,
    `echo 'require("node:child_process").exec("npm run hello", { cwd: "child" }, (e, o) => console.log("EXEC_DONE", e, o.split("\\n").at(-2)));' > exec-npm.cjs`,
  );
  await runTerminalLineSettled(page, 'node exec-npm.cjs');
  expect(await terminalBuffer(page)).toContain('EXEC_DONE null from-script');
  expect(images).toEqual([]);

  // No check for a newer npm: a gate lane answers no metadata (ADR-0586).
  const line = 'npm_config_update_notifier=false npm --prefix child pkg get version';
  await runTerminalLineSettled(page, line, 60_000);
  expect(await terminalHistoryExitCode(page, line)).toBe(0);
  expect(await terminalBuffer(page)).toContain('"1.2.3"');
  expect(images).toEqual([200]);
});
