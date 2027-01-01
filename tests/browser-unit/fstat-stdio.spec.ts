/** `fs.fstat` of fds 1 and 2 in the Workbench terminal, line by line against Node under `/bin/sh`. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import {
  cpChildOutput,
  cpChildOutputNode,
  cpChildOutputRifty,
} from '../../tools/node-parity-runner/cases/fs/cp-replaced-fd-program.ts';
import { FSTAT_STDIO_FILES, fstatStdioLines } from '../fixtures/fstat-stdio/program.ts';
import { terminalLineSync } from '../fixtures/terminal-oracle.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, readOwnerFile } from './fixtures.ts';

const LINES = [
  ...fstatStdioLines('file'),
  // What the terminal alone has: fds left on it, and npm between the line and the program.
  'node probe.cjs r15',
  'node probe.cjs r16 f16 > f16',
  'node probe.cjs r17 g17 2> g17',
  'npm run probe --silent -- r18 f18 > f18',
  `node -e "require('child_process').exec('node probe.cjs r19 g19 2> g19')"`,
  // A thread's are its process's, for its children too.
  'node thread.cjs r20',
  'node thread.cjs r21 f21 g21 > f21 2> g21',
  'node thread.cjs child r22 2> /dev/null',
  'node thread.cjs child r23 f23 g23 > f23 2> g23',
  // Open for reading.
  'node probe.cjs r24 old.txt 1< old.txt',
  'node probe.cjs r25 old.txt 3< old.txt 2<&3',
];
const FILES = {
  ...FSTAT_STDIO_FILES,
  'package.json': JSON.stringify({
    name: 'stdio-fd',
    private: true,
    scripts: { probe: 'node probe.cjs', dev: 'node server.cjs' },
  }),
  'say.cjs': `const fs = require('node:fs');
let said;
try { said = fs.fstatSync(1).isFile() ? 'a file' : 'no file'; } catch (error) { said = error.message; }
fs.writeFileSync(process.argv[2], said);
`,
  'replaced.cjs': `const fs = require('node:fs');
fs.renameSync('a', 'b');
fs.writeFileSync('a', 'another');
require('./say.cjs');
`,
  'copied.cjs': `require('node:fs').cpSync('old.txt', 'd');
require('./say.cjs');
`,
  'child-output.cjs': cpChildOutput,
  // The main thread copies over its stdout; a thread running since before says what it is told.
  'thread-output.cjs': `const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
const size = () => { try { return fs.fstatSync(1).size; } catch (e) { return e.name; } };
const thread = new Worker("const { parentPort } = require('node:worker_threads');" +
  "const size = () => require('node:fs').fstatSync(1).size; const before = size();" +
  "parentPort.once('message', () => parentPort.postMessage(before + ' ' + size())); parentPort.postMessage('ready');", { eval: true });
thread.on('message', (message) => {
  if (message === 'ready') { fs.cpSync('old.txt', 'th'); thread.postMessage('copied'); return; }
  fs.writeFileSync('t1', 'thread ' + message + ', main ' + size());
});
`,
  'wrapped.cjs': `const out = require('node:fs').createWriteStream(null, { fd: 1, autoClose: false });
require('node:child_process').spawn('node', ['say.cjs', 's3'], { stdio: ['ignore', out, process.stderr] });
`,
  'removed.cjs': `const fs = require('node:fs');
const out = fs.createWriteStream('c').on('open', () => {
  fs.unlinkSync('c');
  require('node:child_process').spawn('node', ['say.cjs', 's1'], { stdio: ['ignore', out, 'ignore'] });
});
`,
  'thread.cjs': `const { Worker } = require('node:worker_threads');
const [child, ...args] = process.argv.slice(2);
const code = child === 'child'
  ? "require('node:child_process').spawn('node', ['probe.cjs', ...workerData], { stdio: 'inherit' })"
  : "process.argv = ['node', 'probe.cjs', ...workerData]; require('./probe.cjs')";
new Worker("const { workerData } = require('node:worker_threads');" + code, {
  eval: true,
  workerData: child === 'child' ? args : [child, ...args],
});
`,
  'server.cjs': `const fs = require('node:fs');
require('node:http').createServer().listen(4100, () => {
  fs.writeFileSync('served', String([1, 2].map((fd) => fs.fstatSync(fd).ino === fs.statSync('fg'[fd - 1]).ino)));
  console.log('to the file');
  process.exit();
});
`,
};
/** Rifty does not know, and says so; Node: `a file`. */
const UNKNOWN = [
  'node replaced.cjs s0 > a',
  'node removed.cjs',
  'node copied.cjs s2 > d',
  'node wrapped.cjs > e',
];
/** A Worker child's stdout under a `cp`, its parent's or its own (`runtime-js/fs-cp-replaced-file-identity`). */
const CP_CHILD = 'node child-output.cjs > t0';
const CP_THREAD = 'node thread-output.cjs > th';

async function boot(page: Page, kind: 'node-cli' | 'node-server'): Promise<void> {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: `bu-fstat-stdio-${kind}`,
    persistence: 'ephemeral',
    plan: {
      id: 'scratch',
      starterId: 'stdio-fd',
      templateId: 'browser-unit:stdio-fd',
      files: Object.fromEntries(Object.entries(FILES).map(([name, text]) => [`/${name}`, text])),
      firstMaterialization: { kind: 'install' },
      ...(kind === 'node-cli'
        ? { kind, entryPath: '/probe.cjs' }
        : { kind, entryPath: '/server.cjs', port: 4100 }),
    },
  });
}
async function read(page: Page, name: string): Promise<string> {
  const file = await readOwnerFile(page, `/scratch/${name}`);
  return file.ok ? file.text : file.error;
}

test('fs.fstat(1) and (2) are what the line connects them to', async ({ page }) => {
  test.setTimeout(120_000);
  const root = mkdtempSync(join(tmpdir(), 'rifty-fstat-stdio-'));
  const node = (line: string) =>
    terminalLineSync(line, { cwd: root, env: { PATH: process.env.PATH, HOME: root } });
  const result = (name: string) => readFileSync(join(root, name), 'utf8');
  const expected: string[] = [];
  try {
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, name), text);
    for (const [n, line] of LINES.entries()) {
      node(line);
      expected.push(`${line}\n${result(`r${n}`)}`);
    }
    for (const [n, line] of UNKNOWN.entries()) {
      node(line);
      expect(result(`s${n}`), line).toBe('a file');
    }
    node(CP_CHILD);
    expect(result('t0')).toBe(cpChildOutputNode);
    node(CP_THREAD);
    expect(result('t1')).toBe('thread 0 0, main 0');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  await boot(page, 'node-cli');
  try {
    const actual: string[] = [];
    for (const [n, line] of LINES.entries()) {
      await execLine(page, line);
      actual.push(`${line}\n${await read(page, `r${n}`)}`);
    }
    expect(actual).toEqual(expected);
    for (const [n, line] of UNKNOWN.entries()) {
      await execLine(page, line);
      expect.soft(await read(page, `s${n}`), line).toContain('Not implemented: fs.fstat');
    }
    await execLine(page, CP_CHILD);
    expect.soft(await read(page, 't0')).toBe(cpChildOutputRifty);
    await execLine(page, CP_THREAD);
    expect.soft(await read(page, 't1')).toBe('thread 0 8, main NotImplementedError');
  } finally {
    await closeOwner(page);
  }
});

test('a dev server with its output in files starts and knows them', async ({ page }) => {
  test.setTimeout(60_000);
  await boot(page, 'node-server');
  try {
    const run = await execLine(page, 'npm run dev > f 2> g');
    expect([run.exit, await read(page, 'served')], await read(page, 'g')).toEqual([0, 'true,true']);
    expect(await read(page, 'f')).toMatch(/to the file\n$/);
  } finally {
    await closeOwner(page);
  }
});
