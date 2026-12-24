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
 * PROD-build acceptance for #614: `process.exit()` beside children and threads leaves none behind and
 * runs nothing queued. In a production build the node-entry bundle spawns through its own kernel copy
 * while `process` comes from the kernel bundle (traps: prod-dual-copy-buffer); both reach the one host
 * (ADR-0666). Node v24.16.0 (5/5 each): the exit codes and `TX|` rows below; `TX|late` never prints.
 */

const LATE = 'Promise.resolve().then(() => console.log("TX|late"));';
const SPAWN =
  'const { Worker } = require("node:worker_threads"); const w = new Worker("./t.cjs"); ';
const FILES: readonly (readonly [string, string])[] = [
  [
    't.cjs',
    'const { parentPort } = require("node:worker_threads"); parentPort.postMessage("up"); ' +
      'setInterval(() => {}, 1e6);',
  ],
  [
    'te.cjs',
    `const { parentPort } = require("node:worker_threads"); parentPort.postMessage("up"); ${LATE} process.exit(3);`,
  ],
  ['c.cjs', 'process.stdout.write("child");'],
  // A wrapper's shape (cross-env): its child's end is its own.
  [
    'wrap.cjs',
    `const c = require("node:child_process").spawn("node", ["c.cjs"], { stdio: ["ignore", "pipe", "inherit"] }); let out = ""; c.stdout.on("data", (d) => { out += d; }); c.once("close", () => { console.log("TX|" + out); ${LATE} process.exit(8); });`,
  ],
  ['live.cjs', `${SPAWN}w.once("message", () => { ${LATE} process.exit(5); });`],
  ['start.cjs', `${SPAWN}w.once("online", () => { ${LATE} process.exit(6); });`],
  // Its 'exit' listener ends the Worker, as rolldown's WASI binding ≥ 1.3.4 does.
  [
    'exl.cjs',
    `${SPAWN}w.once("message", () => { process.once("exit", () => { void w.terminate(); }); process.exit(4); });`,
  ],
  [
    'inth.cjs',
    'const { Worker } = require("node:worker_threads"); const w = new Worker("./te.cjs"); ' +
      'w.once("exit", (c) => console.log("TX|thread" + c));',
  ],
  [
    'exs.cjs',
    `const { execSync } = require("node:child_process"); console.log("TX|" + execSync("node c.cjs")); ${LATE} process.exit(7);`,
  ],
];
const SHAPES: readonly {
  readonly file: string;
  readonly exit: number;
  readonly rows: readonly string[];
}[] = [
  { file: 'live.cjs', exit: 5, rows: [] },
  { file: 'start.cjs', exit: 6, rows: [] },
  { file: 'exl.cjs', exit: 4, rows: [] },
  { file: 'inth.cjs', exit: 0, rows: ['TX|thread3'] },
  { file: 'exs.cjs', exit: 7, rows: ['TX|child'] },
  { file: 'wrap.cjs', exit: 8, rows: ['TX|child'] },
];
const ROUNDS = 3;

test.describe('production build — process.exit() beside children and threads (#614)', () => {
  test('exit codes and output as Node, no Worker left', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
    test.setTimeout(420_000);
    await bootProjectFiles(page);
    expect(await page.evaluate(() => globalThis.crossOriginIsolated)).toBe(true);
    await expectViteDevServerReady(page, 5173, 120_000);
    await openShellTerminal(page);
    for (const [name, source] of FILES) {
      await runTerminalLineSettled(page, `echo '${source}' > ${name}`);
    }

    const baseline = page.workers();
    const added = () => page.workers().filter((worker) => !baseline.includes(worker)).length;
    for (const shape of SHAPES) {
      for (let round = 1; round <= ROUNDS; round += 1) {
        const line = `node ${shape.file} ${round}`;
        const before = (await terminalBuffer(page)).length;
        await runTerminalLineSettled(page, line);
        expect(await terminalHistoryExitCode(page, line), line).toBe(shape.exit);
        const rows = (await terminalBuffer(page))
          .slice(before)
          .replaceAll('\r', '')
          .split('\n')
          .filter((row) => row.startsWith('TX|'));
        expect(rows, line).toEqual(shape.rows);
        // Chromium force-ends a busy Worker 2 s after terminate(); a retired one is gone well inside 10 s.
        await expect.poll(added, { timeout: 10_000, message: `${line}: Workers left` }).toBe(0);
      }
    }
  });
});
