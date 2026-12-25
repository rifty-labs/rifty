/**
 * `timeout` over a tree of programs, typed, in an npm script and under `child_process`.
 * Readings: Node 24.16.0 under GNU coreutils 9.7 `timeout`, 2026-12-24.
 */
import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';

/** GNU's own child gets the signal twice now and then; output of two processes comes in either order. */
const seen = (text: string) =>
  [...new Set(stripVTControlCharacters(text).replaceAll('\r', '').split('\n'))]
    .filter(Boolean)
    .sort();
const UP = ['RD', 'child up'];
const HEARD = ['child got SIGTERM', 'server got SIGTERM'];

/** `up`: how many trees are to run when the time is out; a slow machine's start gets a longer time. */
const ROWS: readonly {
  readonly line: (seconds: number) => string;
  readonly out: readonly string[];
  readonly up?: number;
}[] = [
  { line: (s) => `PORT=4321 timeout ${s} npm run -s dev`, out: [...UP, ...HEARD, 'st 124'], up: 1 },
  // The port is free: the same server starts again.
  {
    line: (s) => `PORT=4321 timeout -p ${s} node server.cjs`,
    out: [...UP, ...HEARD, 'st 5'],
    up: 1,
  },
  {
    line: (s) => `timeout -k ${s / 2} ${s} node server.cjs deaf`,
    out: [...UP, ...HEARD, 'st 137'],
    up: 1,
  },
  { line: (s) => `timeout -s KILL ${s} node server.cjs`, out: [...UP, 'st 137'], up: 1 },
  // The line goes on, as after no Ctrl-C.
  { line: () => 'timeout -s INT 2 node -e "setInterval(()=>{},1000)"', out: ['st 124'] },
  { line: (s) => `T=${s} npm run -s guarded`, out: [...UP, ...HEARD, 'st 124'], up: 1 },
  {
    line: (s) => `timeout ${s} sh -c 'node server.cjs; echo after'`,
    out: [...UP, ...HEARD, 'st 124'],
    up: 1,
  },
  { line: () => 'timeout 2 node -e "for(;;);"', out: ['st 124'] },
  // The status is that of the program, through `env` and a `timeout` whose own -k goes on.
  { line: (s) => `timeout -p ${s} env A=1 node server.cjs`, out: [...UP, ...HEARD, 'st 5'], up: 1 },
  {
    line: (s) => `timeout ${s} timeout -k ${s / 2} 0 node server.cjs deaf`,
    out: [...UP, ...HEARD, 'st 137'],
    up: 1,
  },
  // The outer's SIGTERM after the inner's own is no second one.
  {
    line: (s) => `timeout ${s + 1} timeout -k 3 ${s} node server.cjs deaf`,
    out: [...UP, ...HEARD, 'st 137'],
    up: 1,
  },
  // Under GNU the server would live on without its `timeout`.
  {
    line: (s) => `timeout -s USR1 ${s} timeout 60 node server.cjs`,
    out: [
      ...UP,
      "timeout: Not implemented: shell.timeout.nested-signal (SIGUSR1 would end this timeout and leave 'node' running)",
      'st 1',
    ],
    up: 1,
  },
  // A job of the line goes with it, unheard (compat/shell.md).
  {
    line: (s) => `timeout ${s} sh -c 'node server.cjs & wait'`,
    out: [...UP, 'st 124'],
    up: 1,
  },
  { line: () => 'timeout 0.05 node server.cjs', out: ['st 124'] },
  { line: () => 'timeout 60 node -e "console.log(1)"', out: ['1', 'st 0'] },
  {
    line: (s) => `node spawn.cjs ${s}`,
    out: [
      'exec 137 null [RD|child got SIGTERM|child up|server got SIGTERM]',
      'own 5 null [RD|child got SIGTERM|child up|server got SIGTERM]',
      'sleep 124 null []',
      'taken 124 null []',
      'tree 124 null [RD|child got SIGTERM|child up|server got SIGTERM]',
      'st 0',
    ],
    up: 3,
  },
  // `$!` is timeout, node its child.
  {
    line: () =>
      `sh -c 'timeout 60 node -p process.ppid > a & echo $! > b; wait $!; echo "job $?"; [ "$(cat a)" = "$(cat b)" ]'`,
    out: ['job 0', 'st 0'],
  },
  {
    line: () => `sh -c 'timeout 2 node -e "for(;;);" & wait $!; echo "job $?"'`,
    out: ['job 124', 'st 0'],
  },
  { line: () => 'ps | grep -c node', out: ['0', 'st 1'] },
];

/** Whether `trees` servers and their children had started. */
const started = (text: string, trees: number) =>
  UP.every((word) => text.split(word).length > trees);

test('timeout ends a program and its children as GNU does', async ({ page }) => {
  test.setTimeout(420_000);
  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'terminal-timeout',
    template: 'hidden-empty',
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/assets/npm.bin',
  });
  try {
    for (const name of ['server.cjs', 'spawn.cjs'])
      await writeOwnerFile(
        page,
        `/scratch/${name}`,
        readFileSync(new URL(`./fixtures/terminal-timeout/${name}`, import.meta.url), 'utf8'),
      );
    const scripts = { dev: 'node server.cjs', guarded: 'timeout $T node server.cjs' };
    // Its own version is no subject here: a gate lane has no `GET /npm` (ADR-0586).
    await writeOwnerFile(page, '/scratch/.npmrc', 'update-notifier=false\n');
    await writeOwnerFile(page, '/scratch/package.json', JSON.stringify({ name: 'm', scripts }));
    for (const { line, out, up = 0 } of ROWS) {
      let seconds = 5;
      let run = await execLine(page, `${line(seconds)}; echo "st $?"`);
      while (!started(run.out, up) && seconds < 45) {
        seconds *= 3;
        run = await execLine(page, `${line(seconds)}; echo "st $?"`);
      }
      expect.soft(seen(run.out), line(seconds)).toEqual([...out].sort());
    }
    // Ctrl-C is its signal too: -k counts from the first, a program that dies of it ends the line.
    const deaf = `timeout -k 3 60 node -e "process.on('SIGINT',()=>console.log('got'));setInterval(()=>{},1e3);console.log('up')"`;
    const pressed = await execLineKeys(page, `${deaf}; echo "st $?"`, [
      { after: 'up', key: '\x03' },
      { after: 'got', key: '\x03' },
    ]);
    expect.soft(seen(pressed.out.replaceAll('^C', ''))).toEqual(['got', 'st 137', 'up']);
    expect.soft(pressed.out.split('got')).toHaveLength(3);
    const cut = await execLineKeys(page, 'echo up; timeout 60 sleep 30; echo after', [
      { after: 'up', key: '\x03' },
    ]);
    expect
      .soft([seen(cut.out), cut.exit])
      .toEqual([['^C', 'up'], { code: null, signal: 'SIGINT' }]);
  } finally {
    await closeOwner(page);
  }
});
