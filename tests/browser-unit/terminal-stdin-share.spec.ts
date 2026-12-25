import { expect, test } from '@playwright/test';
import { WASI_POLL_JS } from '../../tools/node-parity-runner/cases/wasi/poll-guest.ts';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  bootOwner,
  closeOwner,
  execLineKeys,
  gotoHarness,
  resizeTerminal,
  writeOwnerFile,
} from './fixtures.ts';
import { runNpmRunOracle } from './fixtures/tty-inherit-npm-run.ts';
import { type PtyStep, ttyTranscript } from './fixtures/tty-inherit-programs.ts';

// Every process of a job shares the terminal's stdin: bytes a child does not read stay for the
// next reader (backlog terminal/stdin-read-demand PR 3). Oracle: the same files and line under
// Node 24.16.0 + npm 11.21.3 in a script(1) PTY (`sh -c` runs the line, as the shell does), keys
// typed after the same step markers. A program waits on its terminal's resize (SIGWINCH), sent
// after the typed line's echo; an interval keeps it alive meanwhile.
const WAIT = 'setInterval(()=>{},1e3);';

const PARENT_READS =
  'c.on("exit",()=>{const b=Buffer.alloc(100);const n=require("fs").readSync(0,b);' +
  'console.log("PARENT:"+n+":"+b.subarray(0,n).toString("hex"))});';

const FILES: Readonly<Record<string, string>> = {
  'build.cjs': `${WAIT}console.log("BUILD_READY");process.stdout.on("resize",()=>{console.log("BUILT");process.exit(0)});`,
  'first.cjs': 'console.log("FIRST_DONE");',
  'gate.cjs': `${WAIT}console.log("GATE_READY");process.stdout.on("resize",()=>{console.log("GATE_DONE");process.exit(0)});`,
  'ask.cjs':
    'const b=Buffer.alloc(100);const n=require("fs").readSync(0,b);' +
    'console.log("ASK:"+JSON.stringify(b.subarray(0,n).toString()));',
  'noread.cjs': `${WAIT}console.log("CHILD_READY");process.stdout.on("resize",()=>process.exit(0));`,
  'poll.cjs': `${WASI_POLL_JS}console.log("POLL_READY");console.log("POLLED:"+poll([{read:0}])[1][3]);`,
  'pollend.cjs': `${WASI_POLL_JS}console.log("POLL_READY");console.log("POLLED:"+poll([{read:0}])[1]);`,
  'asnoread.cjs':
    'require("child_process").spawn(process.execPath,["noread.cjs"],{stdio:"inherit"})' +
    '.on("exit",()=>console.log("PARENT_DONE"));',
  'shnoread.cjs':
    'require("child_process").spawn("sh",["-c","node noread.cjs"],{stdio:"inherit"})' +
    '.on("exit",()=>console.log("PARENT_DONE"));',
  'kid.cjs':
    'console.log("KID_READY");const b=Buffer.alloc(100);const n=require("fs").readSync(0,b);' +
    'console.log("KID:"+JSON.stringify(b.subarray(0,n).toString()));',
  'shread.cjs':
    'require("child_process").spawn("sh",["-c","node kid.cjs"],{stdio:"inherit"})' +
    '.on("exit",()=>console.log("PARENT_DONE"));',
  'twice.cjs':
    'const fs=require("fs");const b=Buffer.alloc(100);console.log("TWICE_READY");' +
    'let n=fs.readSync(0,b);console.log("FIRST:"+n+":"+b.subarray(0,n).toString("hex"));' +
    'n=fs.readSync(0,b);console.log("SECOND:"+n+":"+b.subarray(0,n).toString("hex"));',
  // On the child's exit the parent reads fd 0: the line after the child's `^D` and `z⏎`.
  'inhtwice.cjs': `const c=require("child_process").spawn(process.execPath,["twice.cjs"],{stdio:"inherit"});${PARENT_READS}`,
  'shtwice.cjs': `const c=require("child_process").spawn("sh",["-c","node twice.cjs"],{stdio:"inherit"});${PARENT_READS}`,
  // Three lines and a `^D` typed while the child is blocked: a terminal gives a line a read, a pipe all.
  'ahead.cjs':
    'setInterval(()=>{},1e3);const fs=require("fs");fs.rmSync("typed",{force:true});' +
    'process.stdout.on("resize",()=>fs.writeFileSync("typed","yes"));' +
    'require("child_process").spawn(process.execPath,["lines.cjs",process.argv[2]],{stdio:"inherit"})' +
    '.on("exit",()=>process.exit());',
  'lines.cjs':
    'const fs=require("fs");const b=Buffer.alloc(100);console.log("LINES_READY");' +
    'while(!fs.existsSync("typed"))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);' +
    'const show=(d)=>console.log("LINE:"+Buffer.from(d).toString("hex"));' +
    'if(process.argv[2]==="sync")for(let i=0;i<4;i++)show(b.subarray(0,fs.readSync(0,b)));' +
    'else process.stdin.on("data",show).on("end",()=>{console.log("END");process.exit()});',
  'package.json': `${JSON.stringify({
    name: 'app',
    version: '1.0.0',
    // `gated`: its first child exits before the line is typed; the second, not reading, holds
    // sh and npm open meanwhile.
    scripts: { build: 'node build.cjs', gated: 'node first.cjs && node gate.cjs' },
  })}\n`,
  // No registry traffic (update check) nor a timing-dependent spinner frame on either side.
  '.npmrc': 'update-notifier=false\nprogress=false\n',
};

const typed = (ready: string, line: string): PtyStep[] => [
  { after: ready, key: `${line}\r` },
  { after: line, resize: [100, 24] },
];

const ctrlDThenLines: PtyStep[] = [
  { after: 'TWICE_READY', key: '\x04' },
  { after: 'FIRST:', key: 'z\r' },
  { after: 'SECOND:', key: 'w\r' },
];

const ROWS: readonly { readonly line: string; readonly steps: readonly PtyStep[] }[] = [
  // The everyday face: the next command typed while `npm run build` (npm → sh -c → node, none
  // reading) runs. Node: the next command reads it.
  { line: 'npm run build; node ask.cjs', steps: typed('BUILD_READY', 'yes') },
  // Typed after the script's first child exited (its sh holds a read no more), before npm exits.
  { line: 'npm run gated; node ask.cjs', steps: typed('GATE_READY', 'yes') },
  // node → sh -c → node, the grandchild not reading (Node `sh-noread`).
  { line: 'node shnoread.cjs; node ask.cjs', steps: typed('CHILD_READY', 'yes') },
  // node → node on inherited stdin, not reading (Node `async-child-noread`).
  { line: 'node asnoread.cjs; node ask.cjs', steps: typed('CHILD_READY', 'yes') },
  // A `node:wasi` guest polls the terminal and leaves: the line it found is the next command's.
  { line: 'node poll.cjs; node ask.cjs', steps: [{ after: 'POLL_READY', key: 'yes\r' }] },
  // Its `^D` too: the next command's read ends on it.
  { line: 'node pollend.cjs; node ask.cjs', steps: [{ after: 'POLL_READY', key: '\x04' }] },
  // A reading grandchild takes its line; the next line stays for the next command (`sh-read`).
  {
    line: 'node shread.cjs; node ask.cjs',
    steps: [
      { after: 'KID_READY', key: 'one\r' },
      { after: 'PARENT_DONE', key: 'two\r' },
    ],
  },
  ...['sync', 'stream'].map((how) => ({
    line: `node ahead.cjs ${how}`,
    steps: [
      {
        after: 'LINES_READY',
        key: how === 'sync' ? 'one\rtwo\r\x04three\r' : 'one\rtwo\rthree\r\x04',
      },
      { after: 'three', resize: [100, 24] },
    ] satisfies PtyStep[],
  })),
  // A cooked `^D` answers the inheriting child's one read; its next read and then its parent's take
  // the next lines (Node `inh-twice`, `sh-twice`: 0, 7a0a, then the parent 770a).
  ...['node inhtwice.cjs', 'node shtwice.cjs'].map((line) => ({ line, steps: ctrlDThenLines })),
];

test('a line no descendant reads stays for the next command, as Node under a PTY', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'stdin-share',
    template: 'hidden-empty',
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/assets/npm.bin',
  });
  try {
    for (const [name, text] of Object.entries(FILES))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    for (const row of ROWS) {
      const oracle = await runNpmRunOracle(FILES, `sh -c '${row.line}'`, row.steps);
      expect(oracle.status, oracle.out).toBe(0);
      const rifty = await execLineKeys(page, row.line, row.steps);
      expect.soft(ttyTranscript(rifty.out), row.line).toBe(oracle.out);
      expect.soft(rifty.exit, row.line).toEqual({ code: 0, signal: null });
      // One terminal for every row; the oracle's PTY is fresh, 80x24, each time.
      await resizeTerminal(page, 80, 24);
    }
  } finally {
    await closeOwner(page);
  }
});
