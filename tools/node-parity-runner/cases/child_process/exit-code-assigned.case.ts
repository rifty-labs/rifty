import type { ParityCase } from '../../src/types.ts';

/** `exitCode` and `signalCode` are the program's to write (mocha's own test helper does), the exit writes over them. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  code: `
const { spawn, ChildProcess } = require('node:child_process');
const of = (child) => ['exitCode', 'signalCode'].map((key) => JSON.stringify(Object.getOwnPropertyDescriptor(child, key)));
console.log(of(new ChildProcess()));
const child = spawn('node', ['-e', 'process.exit(3)']);
console.log(of(child));
child.exitCode = 7;
child.signalCode = 'mine';
console.log(child.exitCode, child.signalCode);
child.on('exit', (code, signal) => {
  console.log(code, signal, child.exitCode, child.signalCode);
  child.exitCode = 0;
});
child.on('close', (code, signal) => {
  console.log('close', code, signal, child.exitCode);
  const killed = spawn('node', ['-e', 'setInterval(() => {}, 1000)']);
  killed.exitCode = 5;
  killed.on('spawn', () => killed.kill());
  killed.on('exit', (code, signal) => console.log(code, signal, killed.exitCode, killed.signalCode));
});
`,
} satisfies ParityCase;
