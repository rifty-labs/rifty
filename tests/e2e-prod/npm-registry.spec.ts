import { expect, test } from '@playwright/test';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  bootProjectFiles,
  expectViteDevServerReady,
  openShellTerminal,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from '../e2e/helpers/playground.ts';

test('production Playground passes the public registry route to its Node worker', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const origin = new URL(registryUpstream({})).origin;
  await page.context().route(`${origin}/__probe`, (r) => r.abort());
  await page
    .context()
    .route('**/npm-registry/__probe', (r) => r.fulfill({ body: 'registry-reply' }));
  await bootProjectFiles(page);
  await expectViteDevServerReady(page, 5173, 120_000);
  await openShellTerminal(page);
  const command = `node -e 'require("https").get("${origin}/__probe",r=>r.pipe(process.stdout)).on("error",e=>{throw e})'`;
  await runTerminalLineSettled(page, command);
  expect(await terminalBuffer(page)).toContain('registry-reply');
  expect(await terminalHistoryExitCode(page, command)).toBe(0);
});
