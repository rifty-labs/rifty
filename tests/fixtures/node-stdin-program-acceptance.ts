import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { terminalLineSync } from './terminal-oracle.ts';

/**
 * What an agent pipes into `node`: a one-liner, a script with arguments, ES modules, a script
 * that edits the project, a failing one, and a program that feeds its own `node -` child.
 */
export const STDIN_PROGRAM_FILES: Readonly<Record<string, string>> = {
  'package.json': '{"name":"stdin-program","version":"1.2.3"}\n',
  'lib.cjs': 'exports.bump = (v) => v.replace(/\\d+$/, (n) => Number(n) + 1);\n',
  'util.mjs':
    'export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms, ms));\n',
  'edit.txt': `const fs = require('fs');
const { bump } = require('./lib.cjs');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
pkg.version = bump(pkg.version);
fs.writeFileSync('package.json', JSON.stringify(pkg));
console.log(__filename, process.argv.slice(1), pkg.version);
`,
  'esm.txt': `import { readFile } from 'node:fs/promises';
import { wait } from './util.mjs';
console.log(await wait(5), JSON.parse(await readFile('package.json', 'utf8')).version, typeof require);
`,
  'dynamic.txt': `const module = 'a script: no wrapper redeclares';
const waited = import('./util.mjs').then(({ wait }) => wait(5));
(async () => {
  console.log(module, await waited);
  const { readFile } = await import('node:fs/promises');
  console.log(process.argv[0] === process.execPath, (await readFile('lib.cjs', 'utf8')).length);
})();
`,
  'fail.txt': `console.log('before');
setTimeout(() => console.log('never'), 5);
throw new Error('stdin failure');
`,
  'syntax.txt': 'const a = 1;\nconst b = ;\n',
  'input.txt': 'a\nb\n',
  'main.js': `const c = require('child_process').spawn(process.execPath, ['child.js']);
c.stdout.pipe(process.stdout);
c.stdin.end('a');
`,
  'child.js': `process.on('uncaughtException', e => console.log(e.message));
process.stdin.on('data', () => { throw new Error('x'); });
`,
  'recover.cjs': `process.on('uncaughtException', e => console.log('caught', e.message));
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { throw new Error(JSON.stringify(chunk)); });
process.stdin.on('end', () => console.log('done'));
if (process.stdin.isTTY) console.log('ready');
`,
  'resume.cjs': `const input = process.stdin;
let bytes = 0;
process.on('uncaughtException', e => console.log(e.message));
input.on('data', chunk => {
  if (!bytes) setTimeout(() => { input.pause(); input.resume(); }, 50);
  bytes += chunk.length;
  throw new Error('read ' + bytes);
});
input.on('end', () => console.log('done'));
`,
  'inherit.cjs': `require('child_process').spawn('node', process.argv.slice(2), { stdio: 'inherit' });
`,
  // Blocked from the child's first bytes until its exception handler ran.
  'busy.cjs': `const fs = require('fs');
for (const name of ['got', 'waiting', 'handled']) fs.rmSync(name, { force: true });
require('child_process').spawn('node', ['handled.cjs'], { stdio: 'inherit' });
const poll = setInterval(() => {
  if (!fs.existsSync('got')) return;
  clearInterval(poll);
  fs.writeFileSync('waiting', '');
  const until = Date.now() + 5000;
  while (!fs.existsSync('handled') && Date.now() < until);
  console.log(fs.existsSync('handled') ? 'handled' : 'blocked');
}, 5);
`,
  'handled.cjs': `const fs = require('fs');
process.on('uncaughtException', () => fs.writeFileSync('handled', ''));
process.stdin.on('data', () => {
  fs.writeFileSync('got', '');
  while (!fs.existsSync('waiting'));
  throw new Error('data');
});
`,
  'sync.cjs': `const read = () => require('fs').readSync(0, Buffer.alloc(65536));
process.on('uncaughtException', (e) => console.log(e.message, read(), read()));
process.stdin.on('data', (chunk) => { throw new Error('read ' + chunk.length); });
process.stdin.on('end', () => console.log('done'));
`,
  'read.cjs': `const length = Number(process.argv[2]);
require('fs').read(0, Buffer.alloc(length), 0, length, null, (e, n) => console.log(e, n));
`,
  'parent.cjs': `const { spawn } = require('child_process');
const child = spawn('node', ['-', 'from parent'], { stdio: ['pipe', 'pipe', 'inherit'] });
child.stdout.on('data', (d) => process.stdout.write('child: ' + d));
child.on('close', (code) => console.log('closed', code));
child.stdin.write('console.log(process.argv[2]);');
child.stdin.end('process.exitCode = 6');
`,
};

export const STDIN_PROGRAM_LINES: readonly string[] = [
  'node main.js',
  "printf 'a\\nb\\n' | node recover.cjs",
  'node recover.cjs < input.txt',
  'node resume.cjs < input.txt',
  'printf a > one && node resume.cjs < one',
  `node -e "require('fs').writeFileSync('big', Buffer.alloc(200000))" && node resume.cjs < big`,
  "sh -c 'node read.cjs 1; wc -c' < input.txt",
  'echo "console.log(1)" | node',
  'node - a b < edit.txt',
  'cat esm.txt | node',
  'node < dynamic.txt',
  'node --input-type=module - < esm.txt',
  "echo 'console.log(typeof module)' | node --input-type=module",
  "echo '6 * 7' | node -p",
  'node < fail.txt',
  'node - < syntax.txt',
  "echo 'process.exit(3)' | node -",
  "printf '' | node",
  'node parent.cjs',
  'node --input-type=module -e \'import fs from "node:fs"; console.log(typeof fs.statSync, await 1)\'',
  'node -e \'const module = 1; import("node:path").then((m) => console.log(module, typeof m.join))\' a',
];

/** After the lines above (`big`). No-COI gives a child its parent's input ahead, and no `readSync(0)`. */
export const COI_STDIN_LINES: readonly string[] = [
  'node sync.cjs < big',
  'node inherit.cjs resume.cjs < big',
  'node inherit.cjs inherit.cjs resume.cjs < big',
  "printf 'a\\nb\\n' | node inherit.cjs inherit.cjs recover.cjs",
  'printf a | node busy.cjs',
  'node busy.cjs < one',
];

/** After the lines above (`big`). COI reads at most its 64 KiB pipe at once. */
export const NO_COI_STDIN_LINES: readonly string[] = [
  'node read.cjs 200000 < big',
  "sh -c 'node read.cjs 200000; wc -c' < big",
];

export interface StdinProgramResult {
  readonly line: string;
  readonly code: number | null;
  readonly out: string;
}

const TEST_TIMES =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a terminal's colours
  /(?: (?:\x1b\[90m)?\(\d+(?:\.\d+)?ms\)(?:\x1b\[39m)?|(?<=duration_ms )\d+(?:\.\d+)?)/g;

/** Both streams, as a terminal shows them. The report ends at the error line: frames differ. Without the
 * times of `node --test`. */
export function stdinProgramResult(
  line: string,
  code: number | null,
  out: string,
): StdinProgramResult {
  const lines = out
    .replaceAll('\r\n', '\n')
    .replace(/\/\S+\/(\w+\.js:\d+\n)/, '$1')
    .replace(TEST_TIMES, '')
    .split('\n');
  const error = lines.findIndex((text) => /^\w*Error: /.test(text));
  // An error's brace: behind its last frame in Node, behind the message where rifty drops its own frames.
  if (error !== -1) lines[error] = (lines[error] as string).replace(/ \{$/, '');
  return { line, code, out: (error === -1 ? lines : lines.slice(0, error + 1)).join('\n') };
}

/** The same files and lines under this machine's Node, on pipes or as terminal lines. */
export function nodeStdinProgramResults({
  terminal = false,
  files = STDIN_PROGRAM_FILES,
  lines = STDIN_PROGRAM_LINES,
} = {}): StdinProgramResult[] {
  if (process.version !== 'v24.16.0') throw new Error(`oracle needs v24.16.0: ${process.version}`);
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-stdin-program-'));
  const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: cwd };
  try {
    for (const [name, text] of Object.entries(files))
      writeFileSync(join(cwd, name), text, { mode: 0o755 });
    return lines.map((line) => {
      const run = terminal
        ? terminalLineSync(line, { cwd, env })
        : spawnSync('/bin/sh', ['-c', line], { cwd, env, encoding: 'utf8' });
      return stdinProgramResult(line, run.status, run.stdout + run.stderr);
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
