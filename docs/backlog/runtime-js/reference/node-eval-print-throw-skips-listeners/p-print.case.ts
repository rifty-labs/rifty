/**
 * `pnpm test:parity p-print.case.ts <this dir>`: `node -p` whose print throws, beside `uncaughtException` and
 * `'exit'` listeners (`../../node-eval-print-throw-skips-listeners.md`). Fails by design: the diff is the finding.
 */
const LOG = 'console.log=()=>{throw new Error("log")};';
const rows = [
  ['exit-micro', `${LOG}queueMicrotask(()=>{process.exit(3)});42`],
  [
    'caught-micro',
    `process.on("uncaughtException",e=>process.stderr.write("caught "+e.message+"\\n"));${LOG}queueMicrotask(()=>{process.exit(3)});42`,
  ],
  [
    'caught-timer',
    `process.on("uncaughtException",e=>process.stderr.write("caught "+e.message+"\\n"));${LOG}setTimeout(()=>{process.exit(3)},1);42`,
  ],
  [
    'caught-natural',
    `process.on("uncaughtException",e=>process.stderr.write("caught "+e.message+"\\n"));${LOG}42`,
  ],
  [
    'exitcode-listener',
    `process.on("exit",()=>{process.exitCode=9});${LOG}queueMicrotask(()=>{process.exit(3)});42`,
  ],
  [
    'exit-listener-exits',
    `process.on("exit",()=>process.exit(5));${LOG}queueMicrotask(()=>{process.exit(3)});42`,
  ],
  [
    'exit-listener-throws',
    `process.on("exit",()=>{throw new Error("le")});${LOG}queueMicrotask(()=>{process.exit(3)});42`,
  ],
  ['throw-micro', `${LOG}queueMicrotask(()=>{throw new Error("boom")});42`],
  ['log-only', `${LOG}42`],
  ['really-micro', 'queueMicrotask(()=>{process.reallyExit(3)});42'],
].map(([label, code]) => ({ label, nodeArgv: ['-p', code] }));
export default {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: rows.length,
  nodeCliEval: { sequential: rows },
};
