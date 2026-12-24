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

// Ordinary bash typed and pasted into the Workbench terminal, compared with what bash 5 with real
// node and npm printed for the same lines (packages/shell/fixtures/bash, `program-*` rows).

const fixture = JSON.parse(
  readFileSync(
    new URL('../../packages/shell/fixtures/bash/command-lines-bash-5.json', import.meta.url),
    'utf8',
  ),
) as {
  readonly cases: ReadonlyArray<{
    readonly id: string;
    readonly command: string;
    readonly setup: Readonly<Record<string, string>>;
    readonly bash: { readonly stdout: string; readonly stderr: string };
  }>;
};
const programs = fixture.cases.filter(({ id }) => id.startsWith('program-'));

test.beforeEach(async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(300_000);
  await bootProjectFiles(page);
  await openShellTerminal(page);
});

const promptInput = (page: Page) =>
  page.locator('.rf-terminal-slot[data-active="true"] textarea.xterm-helper-textarea');

/** Text pasted as a browser pastes it: xterm rewrites its line ends. */
async function paste(page: Page, text: string): Promise<void> {
  await promptInput(page).evaluate((input, pasted) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', pasted);
    input.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    );
  }, text);
}

const idle = (page: Page) =>
  expect(page.locator('.rf-terminal-tab[data-active="true"]')).toHaveAttribute(
    'data-running',
    'false',
    { timeout: 60_000 },
  );

/** The terminal's rows without their padding. */
async function rows(page: Page): Promise<string[]> {
  return (await terminalBuffer(page)).split('\n').map((row) => row.replace(/[\s·]+$/u, ''));
}

const shows = (page: Page, ...lines: string[]) =>
  expect
    .poll(async () => `\n${(await rows(page)).join('\n')}\n`, { timeout: 60_000 })
    .toContain(`\n${lines.join('\n')}\n`);

/** What stands after the last row `mark`, up to the prompt. */
async function shownAfter(page: Page, mark: string): Promise<string> {
  const all = await rows(page);
  const rest = all.slice(all.lastIndexOf(mark) + 1);
  const prompt = rest.indexOf('>');
  return rest.slice(0, prompt < 0 ? undefined : prompt).join('\n');
}

test('pasted command lines print what bash, node and npm print', async ({ page }) => {
  for (const { id, command, setup, bash } of programs) {
    const files = Object.entries(setup).map(
      ([path, body]) =>
        `mkdir -p "$(dirname ${path})"; cat > ${path} <<'FILE'\n${body.replace(/[^\n]$/u, '$&\n')}FILE\n`,
    );
    await runTerminalLineSettled(page, `cd; mkdir -p ${id}; cd ${id}`);
    await promptInput(page).focus();
    await paste(page, `${files.join('')}echo "== ${id}"\n${command}`);
    await page.keyboard.press('Enter');
    await shows(page, `== ${id}`);
    await idle(page);
    await expect
      .poll(() => shownAfter(page, `== ${id}`), { message: id, timeout: 10_000 })
      .toBe((bash.stdout + bash.stderr).trimEnd());
  }
});

test('a here-document typed line by line writes the file the next command runs', async ({
  page,
}) => {
  await runTerminalLine(page, "cat > build.js <<'EOF' && node build.js");
  await page.keyboard.insertText("console.log(`built ${6 * 7}`); // it's");
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('EOF');
  await page.keyboard.press('Enter');
  await shows(page, 'built 42');
  await idle(page);
  await runTerminalLineSettled(page, 'node missing.js 2>/dev/null || echo "exit $?"');
  await shows(page, 'exit 1');
});

test('`2>&1` shows output as the program writes it, and Ctrl+C ends the line', async ({ page }) => {
  await runTerminalLineSettled(
    page,
    `echo 'console.log("up"); console.error("warned"); setInterval(() => {}, 1000)' > serve.js`,
  );
  for (const line of ['node serve.js 2>&1; echo after', '{ node serve.js; } 2>&1 && echo after']) {
    await runTerminalLine(page, 'clear');
    // It takes its own echo off the screen.
    await expect.poll(async () => (await rows(page)).join('')).toBe('>');
    await idle(page);
    await runTerminalLine(page, line);
    // The program never ends by itself: what shows did so while it ran.
    await shows(page, 'up', 'warned');
    await page.keyboard.press('Control+c');
    await idle(page);
    expect(await rows(page)).not.toContain('after');
    expect(await terminalHistoryExitCode(page, line)).toBe(130);
  }
  await runTerminalLineSettled(page, 'echo "status $?"');
  await shows(page, 'status 130');
});

test('a loop typed line by line runs, Ctrl+C ends one that starts no program, `exit` keeps the tab', async ({
  page,
}) => {
  await runTerminalLine(page, 'for n in 1 2; do');
  for (const line of ['  [ $n = 1 ] && continue', '  node -p "$n * 21"', 'done']) {
    await page.keyboard.insertText(line);
    await page.keyboard.press('Enter');
  }
  await shows(page, '42');
  await idle(page);
  const loop = 'echo spinning; while true; do :; done; echo after';
  await runTerminalLine(page, loop);
  await shows(page, 'spinning');
  await page.keyboard.press('Control+c');
  await idle(page);
  expect(await rows(page)).not.toContain('after');
  expect(await terminalHistoryExitCode(page, loop)).toBe(130);
  const script = 'set -e; mkdir -p in; cd in; false; echo "went on"';
  await runTerminalLineSettled(page, script);
  expect(await rows(page)).not.toContain('went on');
  expect(await terminalHistoryExitCode(page, script)).toBe(1);
  await runTerminalLineSettled(
    page,
    'false; echo "still here: $(basename "$PWD")" > pwd.txt; cat pwd.txt',
  );
  expect((await rows(page)).some((row) => /^still here: (?!in$)/u.test(row))).toBe(true);
  const quit = 'echo bye; exit 3; echo stayed';
  await runTerminalLineSettled(page, quit);
  expect(await terminalHistoryExitCode(page, quit)).toBe(3);
  expect(await rows(page)).not.toContain('stayed');
  await runTerminalLineSettled(page, 'echo "back"');
  await shows(page, 'back');
  // The terminal's own numbers: the account is the one its programs see.
  await runTerminalLineSettled(
    page,
    'if ((UID == $(node -p "process.getuid()") && RANDOM < 32768)); then echo "mine"; fi',
  );
  await shows(page, 'mine');
});

test('servers started with `&`, their output in a file, answer the lines after', async ({
  page,
}) => {
  await promptInput(page).focus();
  await paste(
    page,
    `echo '{"scripts":{"serve":"node serve.js 4602"}}' > package.json
cat > serve.js <<'EOF'
const port = Number(process.argv[2]);
require('http').createServer((_, res) => res.end('from ' + port)).listen(port, () => console.log('up ' + port));
EOF
cat > get.js <<'EOF'
const get = (port, tries) =>
  require('http')
    .get('http://localhost:' + port, (res) => res.on('data', (d) => console.log(String(d))))
    .on('error', (e) => (tries ? setTimeout(get, 200, port, tries - 1) : console.log(e.message)));
get(process.argv[2], 50);
EOF`,
  );
  await page.keyboard.press('Enter');
  await idle(page);
  for (const line of ['node serve.js 4601 > 1.log 2>&1 &', 'npm run serve > 2.log 2>&1 &'])
    await runTerminalLineSettled(page, line);
  await runTerminalLineSettled(page, 'node get.js 4601; node get.js 4602; tail -n 1 1.log 2.log');
  await shows(
    page,
    'from 4601',
    'from 4602',
    '==> 1.log <==',
    'up 4601',
    '',
    '==> 2.log <==',
    'up 4602',
  );
});
