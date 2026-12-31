/**
 * Run the parity cases (`run-suite.ts`) in a child and own the verdict: a default case runs on the
 * child's own process, so its `process.exit`, exit listeners and `exitCode` reach the child's exit
 * status. Exits non-zero on any divergence or on a run that did not finish, so CI can fail the build.
 */
import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const suite = fileURLToPath(new URL('run-suite.ts', import.meta.url));
const child = spawn(process.execPath, [...process.execArgv, suite, ...process.argv.slice(2)], {
  stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
});
let report = '';
(child.stdio[3] as Readable).setEncoding('utf8').on('data', (chunk: string) => {
  report += chunk;
});
child.on('error', (error) => {
  console.error(error);
  process.exitCode = 1;
});
child.on('close', () => {
  const lines = report.split('\n');
  const field = (key: string) =>
    lines.filter((line) => line.startsWith(`${key} `)).map((line) => line.slice(key.length + 1));
  const [failures] = field('done');
  if (failures !== undefined) {
    process.exitCode = failures === '0' ? 0 : 1;
    return;
  }
  // Whatever ends the child before the last case: a file that does not load, a listener that
  // swallows the error, `process.exit(0)`.
  const ran = lines.filter((line) => line === 'end').length;
  const started = field('start');
  const during = started.length > ran ? `, during ${started.at(-1)}` : '';
  console.error(`run cut short: ${ran} of ${field('total')[0] ?? '?'} case(s)${during}`);
  process.exitCode = 1;
});
