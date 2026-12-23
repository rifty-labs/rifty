import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import {
  bootShell,
  expectTerminalContains,
  openShellTerminal,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const LOCK = path('../registry-locks/bu-vite-7.3.6-dev');
const PROGRAM = path('../fixtures/vite-config-reload.mjs');

// Live Node 24.16.0 with the same Vite, 3 of 3 runs. Not run here: rifty's lock has no esbuild
// binary for the host.
const NODE = [1, 2, 3].flatMap((n) => [
  `config marker ${n} evaluation ${n} true`,
  `server has marker ${n}`,
]);

/** A query makes a new instance of an ES module (`import(url + '?t=')`), as in Node. */
test('a Vite dev server with the native config loader takes each saved vite.config.ts', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(240_000);
  await bootShell(page);
  await openShellTerminal(page);
  const seed = `node -e "Promise.all([['${PROGRAM}','reload.mjs'],['${join(LOCK, 'package.json')}','package.json']].map(([f,to])=>fetch('${new URL(page.url()).origin}/@fs'+f).then((r)=>r.text()).then((t)=>require('fs').writeFileSync(to,t)))).then(()=>console.log('SEEDED'))"`;
  await runTerminalLineSettled(page, seed, 60_000);
  expect(await terminalHistoryExitCode(page, seed)).toBe(0);
  await seedRegistryScenario(page, 'bu-vite-7.3.6-dev');
  await runTerminalLineSettled(page, 'npm install', 180_000);
  await runTerminalLineSettled(page, 'node reload.mjs', 120_000);
  for (const line of NODE) await expectTerminalContains(page, line, 1_000);
  const shown = await terminalBuffer(page);
  expect(shown.match(/^config marker/gmu)).toHaveLength(3);
  expect(await terminalHistoryExitCode(page, 'node reload.mjs')).toBe(0);
});
