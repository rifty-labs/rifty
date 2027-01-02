/** What a program below npm hears of `timeout`. */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Rows } from './index.ts';

const each = `for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'])`;
export const FILES = {
  'package.json': JSON.stringify({
    name: 'p',
    scripts: { x: 'node k.cjs', 'by-exec': 'exec node k.cjs' },
  }),
  '.npmrc': 'update-notifier=false\naudit=false\nfund=false\nprogress=false\n',
  'k.cjs': `${each} process.on(s, () => { console.log('k: ' + s); process.exit(4); });
setTimeout(() => process.exit(9), 60e3); console.log('up');`,
  'start.cjs': `${each} process.on(s, () => {});
require('node:child_process').spawn('npm', ['run', '-s', process.argv[2]], { stdio: 'inherit' });`,
};
/**
 * Each group has a page of its own in rifty. The time is the program's to start in: a cold npm took
 * 5 s there, one started by another program 10 s, on two CPUs.
 */
export const GROUPS = [
  [
    'timeout -s TERM 12 npm run -s x',
    'timeout -s INT 12 npm run -s x',
    'timeout -s HUP 12 npm run -s x',
    'timeout -s QUIT 12 npm run -s x',
    'timeout -s HUP 12 npm run -s by-exec',
  ],
  [
    'timeout -s TERM 25 node start.cjs x',
    'timeout -s INT 25 node start.cjs x',
    'timeout -s QUIT 12 npm run -s by-exec',
  ],
  ['timeout -s TERM 25 node start.cjs by-exec', 'timeout -s INT 25 node start.cjs by-exec'],
] as const;

/** The status of a line and what it printed, line by line. */
export const answer = (code: number | null, stdout: string): string =>
  [code, ...stdout.split(/\r?\n/u).filter((line) => line !== '')].join(' | ');

async function onNode(line: string): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-below-npm-'));
  try {
    for (const [name, source] of Object.entries(FILES)) await writeFile(join(cwd, name), source);
    const child = spawn('sh', ['-c', line], {
      cwd,
      env: { PATH: process.env.PATH ?? '', HOME: cwd },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    const code = await new Promise<number | null>((done) => child.on('close', done));
    return answer(code, out);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export const rows: Rows<string> = Object.fromEntries(
  GROUPS.flat().map((line) => [line, () => onNode(line)]),
);
