import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { bootOwner, closeOwner, execLineKeys, gotoHarness, writeOwnerFile } from './fixtures.ts';
import {
  NPM_RUN_FILES,
  NPM_RUN_LINE,
  NPM_RUN_STEPS,
  runNpmRunOracle,
} from './fixtures/tty-inherit-npm-run.ts';
import {
  TTY_INHERIT_FILES,
  TTY_INHERIT_ROWS,
  TTY_STEP,
  runTtyInheritOracle,
  ttyTranscript,
} from './fixtures/tty-inherit-programs.ts';

// A program on the Workbench terminal passes the terminal on (ADR-0619): a child
// and a grandchild inheriting stdio see a TTY, and their raw mode switches the
// run's one line discipline. Oracle: the same files under Node 24.16.0 in a
// script(1) PTY, keys typed after the same step markers (parity `tty-keys`).

test('a child and a grandchild on inherited stdio share the Workbench terminal as Node under a PTY', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'tty-inherit', template: 'hidden-empty' });
  try {
    for (const [name, text] of Object.entries(TTY_INHERIT_FILES))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    for (const row of TTY_INHERIT_ROWS) {
      const oracle = await runTtyInheritOracle(row);
      expect(oracle.version).toBe('v24.16.0');
      expect(oracle.status, oracle.out).toBe(0);
      const rifty = await execLineKeys(page, `node parent.cjs ${row.argv}`, row.steps);
      expect.soft(ttyTranscript(rifty.out), `row ${row.argv}`).toBe(oracle.out);
      expect.soft(rifty.exit, `row ${row.argv}`).toEqual({ code: 0, signal: null });
      // One terminal for every row; the oracle's PTY is fresh, 80x24, each time. The child
      // waits for that resize, so the run is alive when it lands.
      if (row.steps.some((step) => 'resize' in step))
        await execLineKeys(page, 'node child.cjs resize', [{ after: TTY_STEP, resize: [80, 24] }]);
    }
  } finally {
    await closeOwner(page);
  }
});

test('npm run passes the Workbench terminal through sh -c to its node children as Node under a PTY', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const oracle = await runNpmRunOracle();
  expect(oracle.status, oracle.out).toBe(0);
  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'tty-inherit-npm-run',
    template: 'hidden-empty',
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/assets/npm.bin',
  });
  try {
    for (const [name, text] of Object.entries(NPM_RUN_FILES))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    const rifty = await execLineKeys(page, NPM_RUN_LINE, NPM_RUN_STEPS);
    expect.soft(ttyTranscript(rifty.out)).toBe(oracle.out);
    expect(rifty.exit, rifty.out).toEqual({ code: 0, signal: null });
  } finally {
    await closeOwner(page);
  }
});

// Declared gap (compat process.md): a spawnSync child refuses raw mode (no owner applies it:
// its caller is blocked); its async descendants on the terminal refuse it too, loudly, where
// Node takes the terminal raw. Before, the descendant's frame reached the refusal in its
// parent's relay instead.
const SYNC_RAW = String.raw`const { spawnSync, spawn } = require('node:child_process');
const [role, via] = process.argv.slice(2);
if (role === 'top') {
  spawnSync(process.execPath, [__filename, 'mid', via], { stdio: 'inherit' });
  console.log('top isRaw=' + process.stdin.isRaw);
} else if (role === 'mid') {
  const child = via === 'sh'
    ? spawn('sh', ['-c', 'node sync-raw.cjs leaf'], { stdio: 'inherit' })
    : spawn(process.execPath, [__filename, 'leaf'], { stdio: 'inherit' });
  child.on('exit', (code, signal) => console.log('mid exit ' + code + ' ' + signal));
} else {
  try {
    process.stdin.setRawMode(true);
    console.log('leaf raw accepted');
  } catch (e) {
    console.log(['leaf', process.stdin.isTTY, e.name, e.message, process.stdin.isRaw].join(' '));
  }
}
`;

test('async descendants of a spawnSync child refuse raw mode loudly, as it does', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'tty-inherit-sync', template: 'hidden-empty' });
  try {
    await writeOwnerFile(page, '/scratch/sync-raw.cjs', SYNC_RAW);
    for (const via of ['direct', 'sh']) {
      const rifty = await execLineKeys(page, `node sync-raw.cjs top ${via}`, []);
      expect
        .soft(ttyTranscript(rifty.out), via)
        .toBe(
          'leaf true NotImplementedError Not implemented: process.stdin.setRawMode in a spawnSync child false\n' +
            'mid exit 0 null\ntop isRaw=false\n',
        );
      expect.soft(rifty.exit, via).toEqual({ code: 0, signal: null });
    }
  } finally {
    await closeOwner(page);
  }
});
