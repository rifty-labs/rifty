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
// SIGKILL: a case may listen for the signal or never yield to it.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => child.kill('SIGKILL'));
child.on('close', (code, signal) => {
  const lines = report.split('\n');
  const count = (verdict: string) => lines.filter((line) => line === verdict).length;
  const passed = count('pass');
  const ran = passed + count('fail');
  // Its first line is written before any case runs.
  const total = /^total (\d+)\n/.exec(report)?.[1];
  if (total === String(ran)) {
    process.exitCode = passed === ran && code === 0 ? 0 : 1;
    // What a case's exit listener finds is in no stdout.
    if (passed === ran && code !== 0)
      console.error(`the cases' process ended with ${signal ?? code}`);
    return;
  }
  // Whatever ends the child before the last case: a file that does not load, a listener that
  // swallows the error, `process.exit(0)`.
  const during = lines.findLast((line) => line.startsWith('start '))?.replace('start', ', during');
  console.error(`run cut short: ${ran} of ${total ?? '?'} case(s)${during ?? ''}`);
  process.exitCode = 1;
});
