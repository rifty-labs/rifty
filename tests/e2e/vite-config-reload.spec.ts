import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { inNodeProject, native } from '../fixtures/typescript-programs.ts';
import { registryLock } from '../registry-locks/locks.ts';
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

/** A query makes a new instance of an ES module (`import(url + '?t=')`), as beside real Node. */
test('a Vite dev server with the native config loader takes each saved vite.config.ts', async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(240_000);
  let node = '';
  inNodeProject({}, (dir) => {
    cpSync(PROGRAM, join(dir, 'reload.mjs'));
    cpSync(join(LOCK, 'package.json'), join(dir, 'package.json'));
    const locked = registryLock('bu-vite-7.3.6-dev') !== undefined;
    const flags = ['--no-audit', '--no-fund'];
    // rifty's lock has no esbuild binary for this host.
    const npm = native(dir, [
      'npm',
      'install',
      ...flags,
      ...(locked ? ['--registry', `${baseURL}/npm-registry/`] : []),
    ]);
    expect(npm.status, npm.stderr).toBe(0);
    const run = native(dir, [process.execPath, 'reload.mjs']);
    expect(run.status, run.stderr).toBe(0);
    node = run.stdout;
  });
  expect(node).toContain('config marker 3 evaluation 3 true');

  await bootShell(page);
  await openShellTerminal(page);
  const seed = `node -e "Promise.all([['${PROGRAM}','reload.mjs'],['${join(LOCK, 'package.json')}','package.json']].map(([f,to])=>fetch('${new URL(page.url()).origin}/@fs'+f).then((r)=>r.text()).then((t)=>require('fs').writeFileSync(to,t)))).then(()=>console.log('SEEDED'))"`;
  await runTerminalLineSettled(page, seed, 60_000);
  expect(await terminalHistoryExitCode(page, seed)).toBe(0);
  await seedRegistryScenario(page, 'bu-vite-7.3.6-dev');
  await runTerminalLineSettled(page, 'npm install', 180_000);
  await runTerminalLineSettled(page, 'node reload.mjs', 120_000);
  for (const line of node.trimEnd().split('\n')) await expectTerminalContains(page, line, 1_000);
  const shown = await terminalBuffer(page);
  expect(shown.match(/^config marker/gmu)).toHaveLength(3);
  expect(await terminalHistoryExitCode(page, 'node reload.mjs')).toBe(0);
});
