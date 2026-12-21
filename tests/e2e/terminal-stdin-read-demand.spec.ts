import { type Page, expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  openShellTerminal,
  runTerminalLine,
  runTerminalLineSettled,
  terminalBuffer,
} from './helpers/playground.ts';

// Terminal input moves to a program when it reads, not ahead of it (backlog
// terminal/stdin-read-demand). Node 24.16.0 under a PTY:
// rifty-npm-pnpm-research/terminal-tty/stdin-pull/node-readings.txt. A program
// waits on its terminal's resize (SIGWINCH), sent after the keys on the same port; an
// interval keeps it alive meanwhile (a paused or unread stdin holds no event loop, as Node).
const WAIT = 'setInterval(()=>{},1e3);';

const FILES: Record<string, string> = {
  'ask.cjs':
    'const b=Buffer.alloc(100);const n=require("fs").readSync(0,b);' +
    'console.log("ASK:"+JSON.stringify(b.subarray(0,n).toString()));',
  'build.cjs': `${WAIT}console.log("BUILD_READY");process.stdout.on("resize",()=>{console.log("BUILT");process.exit(0)});`,
  'flow.cjs': `${WAIT}const s=process.stdin;s.once("data",c=>{console.log("FLOW:"+JSON.stringify(c.toString()));s.pause();console.log("FLOW_PAUSED")});process.stdout.on("resize",()=>{console.log("FLOW_DONE");process.exit(0)});console.log("FLOW_READY");`,
  'rawflow.cjs': `${WAIT}const s=process.stdin;s.setRawMode(true);s.once("data",c=>{console.log("RAW1:"+c.toString("hex"));s.pause();console.log("RAW1_PAUSED")});process.stdout.on("resize",()=>{s.setRawMode(false);console.log("RAW1_DONE");process.exit(0)});console.log("RAW1_READY");`,
  // Pauses a turn after its first chunk: the stream has asked again, so pause() withdraws that ask
  // (on the tick pause() queues: the marker follows it).
  'later.cjs': `${WAIT}const s=process.stdin;s.once("data",c=>{console.log("LATER:"+JSON.stringify(c.toString()));setTimeout(()=>{s.pause();process.nextTick(()=>console.log("LATER_PAUSED"))},100)});process.stdout.on("resize",()=>{console.log("LATER_DONE");process.exit(0)});console.log("LATER_READY");`,
  'asinherit.cjs':
    'const c=require("child_process").spawn(process.execPath,["noread.cjs"],{stdio:"inherit"});' +
    'process.stdout.on("resize",()=>{c.kill();console.log("PARENT_DONE");process.exit(0)});',
  'noread.cjs': `${WAIT}console.log("CHILD_READY");`,
  'short.cjs':
    'const b=Buffer.alloc(1);console.log("SHORT_READY");const n=require("fs").readSync(0,b);' +
    'console.log("SHORT:"+n+":"+b.toString("hex"));',
  'twice.cjs':
    'const fs=require("fs");const b=Buffer.alloc(100);console.log("TWICE_READY");' +
    'let n=fs.readSync(0,b);console.log("FIRST:"+n+":"+b.subarray(0,n).toString("hex"));' +
    'n=fs.readSync(0,b);console.log("SECOND:"+n+":"+b.subarray(0,n).toString("hex"));',
  'atwice.cjs':
    'const fs=require("fs");const b=Buffer.alloc(100);const hex=(n)=>n+":"+b.subarray(0,n).toString("hex");' +
    'console.log("ATWICE_READY");fs.read(0,b,0,100,null,(e,n)=>{console.log("AFIRST:"+hex(n));' +
    'fs.read(0,b,0,100,null,(e,n)=>console.log("ASECOND:"+hex(n)))});',
  'ssync.cjs':
    'require("child_process").spawnSync(process.execPath,["build.cjs"],{stdio:"inherit"});',
  'package.json': JSON.stringify({
    name: 'app',
    version: '1.0.0',
    scripts: { build: 'node build.cjs' },
  }),
};

/** A whole output line — never the echoed command line, which spells every marker. */
function line(text: string): RegExp {
  return new RegExp(
    `(?:^|\\n)${text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}[\\s·]*(?:\\n|$)`,
    'u',
  );
}

async function waitFor(page: Page, pattern: RegExp, timeout = 60_000): Promise<void> {
  await expect.poll(() => terminalBuffer(page), { timeout }).toMatch(pattern);
}

async function focusTerminal(page: Page): Promise<void> {
  await page.locator('.rf-terminal-slot[data-active="true"] [data-testid="terminal"]').click();
}

/**
 * Unechoed raw bytes as one paste: one `pty:stdin` frame, sent at once when none is in flight, so
 * the owner takes it before a later resize. Separate keys queue behind each frame's ack (pty-client)
 * and a resize does not; nothing on the page shows that ack. Cooked rows wait for the echo instead.
 */
async function pasteRaw(page: Page, text: string): Promise<void> {
  await page
    .locator('.rf-terminal-slot[data-active="true"] .xterm-helper-textarea')
    .evaluate((area, value) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', value);
      area.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
      );
    }, text);
}

let width = 1280;
/** SIGWINCH to the foreground program; the page sends it after every key already typed. */
async function resize(page: Page): Promise<void> {
  width = width === 1280 ? 1400 : 1280;
  await page.setViewportSize({ width, height: 720 });
}

async function setup(page: Page, browserName: string): Promise<void> {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(180_000);
  await page.setViewportSize({ width, height: 720 });
  await bootProjectFiles(page);
  await openShellTerminal(page);
  for (const [path, text] of Object.entries(FILES)) {
    const b64 = Buffer.from(text).toString('base64');
    await runTerminalLineSettled(
      page,
      `node -e "require('fs').writeFileSync('${path}',Buffer.from('${b64}','base64'))"`,
    );
  }
}

test('a line typed ahead while one program does not read reaches the next command', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await runTerminalLine(page, 'node build.cjs; node ask.cjs');
  await waitFor(page, line('BUILD_READY'));
  await focusTerminal(page);
  await page.keyboard.insertText('yes');
  await page.keyboard.press('Enter');
  await waitFor(page, /BUILD_READY\s*\n\s*yes\s*\n/u);
  await resize(page);
  // The resize, after the typed line, ends build. Node: `ask got "yes\n"`.
  await waitFor(page, /\n\s*yes\s*\n\s*BUILT\s*\n/u);
  await waitFor(page, line('ASK:"yes\\n"'), 30_000);
});

test('a line typed after a flowing reader paused reaches the next command', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await runTerminalLine(page, 'node flow.cjs; node ask.cjs');
  await waitFor(page, line('FLOW_READY'));
  await focusTerminal(page);
  await page.keyboard.insertText('one');
  await page.keyboard.press('Enter');
  await waitFor(page, line('FLOW_PAUSED'));
  await page.keyboard.insertText('two');
  await page.keyboard.press('Enter');
  await waitFor(page, /FLOW_PAUSED\s*\n\s*two\s*\n/u);
  await resize(page);
  await waitFor(page, /\n\s*two\s*\n\s*FLOW_DONE\s*\n/u);
  // Node: `flow got "one\n"`, then `ask got "two\n"`.
  expect(await terminalBuffer(page)).toMatch(line('FLOW:"one\\n"'));
  await waitFor(page, line('ASK:"two\\n"'), 30_000);
});

test('raw keys left by a paused reader reach the next command as one cooked run', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await runTerminalLine(page, 'node rawflow.cjs; node ask.cjs');
  await waitFor(page, line('RAW1_READY'));
  await focusTerminal(page);
  await page.keyboard.press('a');
  await waitFor(page, line('RAW1_PAUSED')); // `a` read: no frame in flight
  await pasteRaw(page, 'bc\n'); // xterm sends a pasted newline as Enter, `\r`
  await resize(page);
  await waitFor(page, line('RAW1_DONE'));
  // Node: `61`, then `ask got "bc\r"` (n_tty: raw input pending at the ICANON switch is one run).
  expect(await terminalBuffer(page)).toMatch(line('RAW1:61'));
  await waitFor(page, line('ASK:"bc\\r"'), 30_000);
});

test('a short read takes part of the line; the rest stays for the next command', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await runTerminalLine(page, 'node short.cjs; node ask.cjs');
  await waitFor(page, line('SHORT_READY'));
  await focusTerminal(page);
  await page.keyboard.insertText('abc');
  await page.keyboard.press('Enter');
  // Node: `short 1 61`, then `ask got "bc\n"`.
  await waitFor(page, line('SHORT:1:61'));
  await waitFor(page, line('ASK:"bc\\n"'), 30_000);
});

test('a line typed while a spawnSync child does not read reaches the next command', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await runTerminalLine(page, 'node ssync.cjs; node ask.cjs');
  await waitFor(page, line('BUILD_READY'));
  await focusTerminal(page);
  await page.keyboard.insertText('yes');
  await page.keyboard.press('Enter');
  await waitFor(page, /BUILD_READY\s*\n\s*yes\s*\n/u);
  await resize(page);
  await waitFor(page, /\n\s*yes\s*\n\s*BUILT\s*\n/u);
  // Node: `ask got "yes\n"`.
  await waitFor(page, line('ASK:"yes\\n"'), 30_000);
});

test('a line typed after a reader paused with its next read asked reaches the next command', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await runTerminalLine(page, 'node later.cjs; node ask.cjs');
  await waitFor(page, line('LATER_READY'));
  await focusTerminal(page);
  await page.keyboard.insertText('one');
  await page.keyboard.press('Enter');
  await waitFor(page, line('LATER_PAUSED'));
  await page.keyboard.insertText('two');
  await page.keyboard.press('Enter');
  await waitFor(page, /LATER_PAUSED\s*\n\s*two\s*\n/u);
  await resize(page);
  await waitFor(page, /\n\s*two\s*\n\s*LATER_DONE\s*\n/u);
  // Node (later-pause): `flow got "one\n"`, then `ask got "two\n"`.
  expect(await terminalBuffer(page)).toMatch(line('LATER:"one\\n"'));
  await waitFor(page, line('ASK:"two\\n"'), 30_000);
});

// An async `stdio: 'inherit'` child reads the parent's stdin on its own demand (Node shares fd 0).
// Node (async-inherit-kill): `ask got "yes\n"`.
test('a line typed while an async inherit child does not read reaches the next command', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await runTerminalLine(page, 'node asinherit.cjs; node ask.cjs');
  await waitFor(page, line('CHILD_READY'));
  await focusTerminal(page);
  await page.keyboard.insertText('yes');
  await page.keyboard.press('Enter');
  await waitFor(page, /CHILD_READY\s*\n\s*yes\s*\n/u);
  await resize(page);
  await waitFor(page, line('PARENT_DONE'));
  await waitFor(page, line('ASK:"yes\\n"'), 30_000);
});

// Typeahead: what no program read is the next prompt's input. bash 5 under a Linux PTY, `npm run`
// (rifty-npm-pnpm-research/terminal-tty/typeahead/readings.txt, stdin-pull/node-readings.txt
// «typeahead to bash's next prompt»): the run's terminal echoes the line, then the prompt draws it
// again and runs it.
async function typeDuringBuild(page: Page, keys: () => Promise<void>, echo: RegExp): Promise<void> {
  await runTerminalLine(page, 'npm run build');
  await waitFor(page, line('BUILD_READY'));
  await focusTerminal(page);
  await keys();
  await waitFor(page, echo);
}

/** The buffer after the run's last output line `marker`: the prompts that followed. */
async function after(page: Page, marker: string): Promise<string> {
  const buffer = await terminalBuffer(page);
  return buffer.slice(buffer.lastIndexOf(`\n${marker}`) + 1);
}

async function typeLine(page: Page, text: string): Promise<void> {
  await page.keyboard.insertText(text);
  await page.keyboard.press('Enter');
}

test('a line typed while npm run build runs runs at the next prompt (line)', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await typeDuringBuild(
    page,
    () => typeLine(page, 'echo TYPED'),
    /BUILD_READY\s*\n\s*echo TYPED\s*\n/u,
  );
  await resize(page);
  await waitFor(page, line('BUILT'));
  await expect
    .poll(() => after(page, 'BUILT'), { timeout: 30_000 })
    .toMatch(/>\s*echo TYPED\s*\n\s*TYPED\s*\n/u);
});

test('two lines typed during a run run in order at two prompts (prompt-two-lines)', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await typeDuringBuild(
    page,
    async () => {
      await typeLine(page, 'echo ONE');
      await typeLine(page, 'echo TWO');
    },
    /echo ONE\s*\n\s*echo TWO\s*\n/u,
  );
  await resize(page);
  await waitFor(page, line('BUILT'));
  await expect
    .poll(() => after(page, 'BUILT'), { timeout: 30_000 })
    .toMatch(/>\s*echo ONE\s*\n\s*ONE\s*\n[\s\S]*>\s*echo TWO\s*\n\s*TWO\s*\n/u);
});

test("a partial line typed during a run is the next prompt's line; Enter runs it (prompt-partial)", async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await typeDuringBuild(
    page,
    () => page.keyboard.insertText('echo PA'),
    /BUILD_READY\s*\n\s*echo PA/u,
  );
  await resize(page);
  // The program's output continues the echoed partial line, as on Linux (x-ctrlD-ahead).
  await waitFor(page, /\necho PABUILT\s*\n/u);
  await expect
    .poll(() => after(page, 'echo PABUILT'), { timeout: 30_000 })
    .toMatch(/>\s*echo PA\s*$/u);
  await typeLine(page, 'RT');
  await expect
    .poll(() => after(page, 'echo PABUILT'), { timeout: 30_000 })
    .toMatch(/>\s*echo PART\s*\n\s*PART\s*\n/u);
});

test('^C during a run flushes the line typed before it (prompt-line-then-^C)', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await typeDuringBuild(page, () => typeLine(page, 'echo X'), /BUILD_READY\s*\n\s*echo X\s*\n/u);
  await page.keyboard.press('Control+c');
  await waitFor(page, /echo X\s*\n\s*\^C/u);
  await runTerminalLineSettled(page, 'echo AFTER');
  const tail = await after(page, 'echo X');
  expect(tail).toMatch(line('AFTER'));
  expect(tail).not.toMatch(line('X'));
});

test('a line typed after ^C during a run runs at the next prompt (prompt-^C-then-line)', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await typeDuringBuild(page, () => page.keyboard.press('Control+c'), /BUILD_READY\s*\n\s*\^C/u);
  await typeLine(page, 'echo Y');
  await expect
    .poll(() => after(page, 'BUILD_READY'), { timeout: 30_000 })
    .toMatch(/>\s*echo Y\s*\n\s*Y\s*\n/u);
});

// A cooked ^D is n_tty's EOF for one read: the next read goes on (backlog terminal/stdin-read-demand).
test('a cooked ^D answers one readSync(0) with 0; the next reads the next line', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await runTerminalLine(page, 'node twice.cjs');
  await waitFor(page, line('TWICE_READY'));
  await focusTerminal(page);
  await page.keyboard.press('Control+d');
  await waitFor(page, line('FIRST:0:'));
  await page.keyboard.insertText('z');
  await page.keyboard.press('Enter');
  // Node (twice-ctrlD): `first 0`, then `second 2 7a0a`.
  await waitFor(page, line('SECOND:2:7a0a'), 30_000);
});

test('a cooked ^D answers one fs.read(0) with 0; the next reads the next line', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await runTerminalLine(page, 'node atwice.cjs');
  await waitFor(page, line('ATWICE_READY'));
  await focusTerminal(page);
  await page.keyboard.press('Control+d');
  await waitFor(page, line('AFIRST:0:'));
  await page.keyboard.insertText('z');
  await page.keyboard.press('Enter');
  // Node (asynctwice): `first 0`, then `second 2 7a0a`.
  await waitFor(page, line('ASECOND:2:7a0a'), 30_000);
});

test('a ^D typed while one program does not read answers the next command one read', async ({
  page,
  browserName,
}) => {
  await setup(page, browserName);
  await runTerminalLine(page, 'node build.cjs; node twice.cjs');
  await waitFor(page, line('BUILD_READY'));
  await focusTerminal(page);
  // Unechoed: one key frame, sent at once (none in flight), so the owner takes it before the resize.
  await page.keyboard.press('Control+d');
  await resize(page);
  await waitFor(page, line('BUILT'));
  await waitFor(page, line('FIRST:0:'));
  await page.keyboard.insertText('z');
  await page.keyboard.press('Enter');
  // Node (ctrlD-typed-ahead): `first 0`, then `second 2 7a0a`.
  await waitFor(page, line('SECOND:2:7a0a'), 30_000);
});
