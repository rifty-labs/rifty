import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  readOwnerFile,
  runDefaultProjectOnce,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';

// ADR-0619: a run's fd 0 is the terminal only when the interactive terminal runs the
// line the user typed (`stdinIsTTY: true`); an auto-started project reads a pipe.
const source = String.raw`
const fs=require('fs'), tty=require('tty');
fs.writeFileSync(process.argv[2]||'project.json',JSON.stringify(
 [!!process.stdin.isTTY,typeof process.stdin.setRawMode,tty.isatty(0),!!process.stdout.isTTY]));
`;

const options = {
  workspaceId: 'bu-project-run-stdin',
  persistence: 'required',
  plan: {
    kind: 'node-cli',
    id: 'scratch',
    starterId: 'project-run-stdin',
    templateId: 'browser-unit:project-run-stdin',
    files: { '/package.json': '{"name":"project-run-stdin","private":true}', '/main.cjs': source },
    firstMaterialization: { kind: 'install' },
    entryPath: '/main.cjs',
  },
} as const;

test.beforeEach(async ({ page }) => {
  await gotoHarness(page);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await bootOwner(page, options);
});
test.afterEach(async ({ page }) => closeOwner(page));

test('an auto-started project has a non-TTY stdin; the same program typed in the terminal has a TTY', async ({
  page,
}) => {
  expect(await runDefaultProjectOnce(page)).toEqual({ code: 0, signal: null });
  expect(JSON.parse((await readOwnerFile(page, '/scratch/project.json')).text)).toEqual([
    false,
    'undefined',
    false,
    true,
  ]);
  const typed = await page.evaluate(async (url) => {
    const fixture = await import(/* @vite-ignore */ url);
    const terminal = fixture.currentProject().terminals.open();
    try {
      return await terminal.run('node main.cjs typed.json', { stdinIsTTY: true }).exited;
    } finally {
      await terminal.close();
    }
  }, sealedWorkbenchFixtureUrl);
  expect(typed).toEqual({ code: 0, signal: null });
  expect(JSON.parse((await readOwnerFile(page, '/scratch/typed.json')).text)).toEqual([
    true,
    'function',
    true,
    true,
  ]);
});
