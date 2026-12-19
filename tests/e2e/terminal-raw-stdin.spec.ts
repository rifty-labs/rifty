import { readFileSync } from 'node:fs';
import { type Page, expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  openShellTerminal,
  runTerminalLine,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';

// ADR-0619: real key presses in the Workbench terminal reach a Node program as
// Node under a Linux PTY delivers them (parity `process/tty-keys-*`).

const RAW_KEYS = ['a', 'Control+c', 'Control+d', 'Enter', 'ArrowUp', 'Tab'] as const;
const RAW_PROGRAM = [
  'const s=process.stdin;const tty=require("node:tty");',
  'console.log("RAW_SHAPE:"+JSON.stringify([s.isTTY,s instanceof tty.ReadStream,s.isRaw,tty.isatty(0)]));',
  'console.log("RAW_SET:"+(s.setRawMode(true)===s)+":"+s.isRaw);',
  'const got=[];',
  's.on("data",c=>{got.push(c.toString("hex"));',
  `if(got.length<${RAW_KEYS.length}){console.log("RAW_NEXT:"+got.length);return}`,
  'console.log("RAW_KEYS:"+got.join(" "));s.setRawMode(false);s.pause()});',
  'console.log("RAW_READY");',
].join('');
const COOKED_PROGRAM = [
  'const s=process.stdin;s.setEncoding("utf8");',
  's.on("data",d=>console.log("COOKED:"+JSON.stringify(d)+":"+s.isRaw));',
  's.on("end",()=>console.log("COOKED_END"));',
  'console.log("COOKED_READY");',
].join('');

const activeTab = (page: Page) => page.locator('.rf-terminal-tab[data-active="true"]');

async function focusTerminal(page: Page): Promise<void> {
  await page.locator('.rf-terminal-slot[data-active="true"] [data-testid="terminal"]').click();
}

/** A whole output line — never the echoed command line, which spells every marker. */
function line(text: string): RegExp {
  return new RegExp(
    `(?:^|\\n)${text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}[\\s·]*(?:\\n|$)`,
    'u',
  );
}

async function waitFor(page: Page, pattern: RegExp): Promise<void> {
  await expect.poll(() => terminalBuffer(page), { timeout: 60_000 }).toMatch(pattern);
}

test('raw-mode keys reach a Node program byte for byte, unechoed; cooked input echoes and ends on ^D', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(240_000);
  await bootProjectFiles(page);
  await openShellTerminal(page);
  await runTerminalLineSettled(page, `echo '${RAW_PROGRAM}' > raw-keys.cjs`);
  await runTerminalLineSettled(page, `echo '${COOKED_PROGRAM}' > cooked-keys.cjs`);

  const rawLine = 'node raw-keys.cjs';
  await runTerminalLine(page, rawLine);
  await waitFor(page, line('RAW_READY'));
  await focusTerminal(page);
  for (const [index, key] of RAW_KEYS.entries()) {
    await page.keyboard.press(key);
    if (index < RAW_KEYS.length - 1) await waitFor(page, line(`RAW_NEXT:${index + 1}`));
  }
  await waitFor(page, line('RAW_KEYS:61 03 04 0d 1b5b41 09'));
  const raw = await terminalBuffer(page);
  expect(raw).toMatch(line('RAW_SHAPE:[true,true,false,true]'));
  expect(raw).toMatch(line('RAW_SET:true:true'));
  // Unechoed: nothing between the program's own lines.
  expect(raw).toMatch(/RAW_READY\s*\n\s*RAW_NEXT:1\s*\n\s*RAW_NEXT:2/u);
  await expect(activeTab(page)).toHaveAttribute('data-running', 'false', { timeout: 30_000 });
  expect(await terminalHistoryExitCode(page, rawLine)).toBe(0);

  const cookedLine = 'node cooked-keys.cjs';
  await runTerminalLine(page, cookedLine);
  await waitFor(page, line('COOKED_READY'));
  await focusTerminal(page);
  await page.keyboard.insertText('ab');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText('c');
  await page.keyboard.press('Enter');
  await waitFor(page, line('COOKED:"ac\\n":false'));
  await page.keyboard.press('Control+d');
  await waitFor(page, line('COOKED_END'));
  await expect(activeTab(page)).toHaveAttribute('data-running', 'false', { timeout: 30_000 });
  expect(await terminalHistoryExitCode(page, cookedLine)).toBe(0);
  // Echoed by the terminal, line by line, as on Node's PTY.
  expect(await terminalBuffer(page)).toMatch(/COOKED_READY\s*\n\s*ac\s*\n\s*COOKED:"ac\\n":false/u);
});

// Node 24.16.0 under a PTY (dash): each route reads the terminal as the program typed directly — TTY,
// a raw key, cooked ^C kills it (rifty-npm-pnpm-research/terminal-tty/r6-fix/routes/routes-node.txt).
const ROUTE_PROGRAM = [
  'const t=process.argv[2];const s=process.stdin;',
  'console.log(t+"_SHAPE:"+JSON.stringify([s.isTTY===true,typeof s.setRawMode]));',
  's.setRawMode(true);s.once("data",k=>{console.log(t+"_RAW:"+k.toString("hex"));',
  's.setRawMode(false);s.on("data",()=>{});console.log(t+"_COOKED")});console.log(t+"_READY");',
].join('');
const ROUTE_FILES: Record<string, string> = {
  'prog.cjs': ROUTE_PROGRAM,
  'node_modules/pkg/cli.js': ROUTE_PROGRAM,
  'launch.sh': 'exec node prog.cjs "$@"\n',
  launch: '#!/bin/sh\nexec node prog.cjs "$@"\n',
  // pnpm 11.5.2's .bin launcher, exec'ing node on ../pkg/cli.js.
  'node_modules/.bin/prog': readFileSync(
    new URL('../fixtures/pnpm-bin-launcher.sh', import.meta.url),
    'utf8',
  ),
};
const ROUTES = [
  ['DIRECT', 'node prog.cjs DIRECT'],
  ['SHC', "sh -c 'node prog.cjs SHC'"],
  ['SHFILE', 'sh launch.sh SHFILE'],
  ['LAUNCH', './launch LAUNCH'],
  ['PNPM', 'prog PNPM'],
] as const;

test('a typed line through sh -c, sh file, a #!/bin/sh or pnpm launcher reads the terminal as typed directly', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(300_000);
  await bootProjectFiles(page);
  await openShellTerminal(page);
  await runTerminalLineSettled(page, 'mkdir -p node_modules/.bin node_modules/pkg');
  for (const [path, text] of Object.entries(ROUTE_FILES)) {
    const b64 = Buffer.from(text).toString('base64');
    await runTerminalLineSettled(
      page,
      `node -e "require('fs').writeFileSync('${path}',Buffer.from('${b64}','base64'),{mode:0o755})"`,
    );
  }
  for (const [tag, typed] of ROUTES) {
    await runTerminalLine(page, typed);
    await waitFor(page, line(`${tag}_READY`));
    expect(await terminalBuffer(page)).toMatch(line(`${tag}_SHAPE:[true,"function"]`));
    await focusTerminal(page);
    await page.keyboard.press('x');
    await waitFor(page, line(`${tag}_RAW:78`));
    await waitFor(page, line(`${tag}_COOKED`));
    await page.keyboard.press('Control+c');
    await expect(activeTab(page)).toHaveAttribute('data-running', 'false', { timeout: 30_000 });
    expect(await terminalHistoryExitCode(page, typed)).toBe(130);
  }
});
