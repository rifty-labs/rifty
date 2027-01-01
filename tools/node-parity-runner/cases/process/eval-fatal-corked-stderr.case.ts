/**
 * Node prints an eval's fatal report natively to fd 2, past a corked `process.stderr`: the report
 * stays, what the program left corked is lost. Each moment of the throw: before the loop's drain
 * (a microtask, a tick, `-p`) and after it (a timer, a rejection). Rows whose report has Node-internal
 * frames keep the user's (`evalErrorStderr`); the rest compare whole.
 */
import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

const CORK = 'process.stderr.cork();';
const THROW = 'throw new Error("boom")';

const sequential: readonly NodeCliEvalInvocation[] = [
  { label: 'corked-microtask', nodeArgv: ['-e', `${CORK}queueMicrotask(()=>{${THROW}})`] },
  { label: 'uncorked-microtask', nodeArgv: ['-e', `queueMicrotask(()=>{${THROW}})`] },
  {
    label: 'corked-sync',
    nodeArgv: ['-e', `${CORK}${THROW}`],
    evalErrorStderr: true,
  },
  {
    label: 'corked-timer',
    nodeArgv: ['-e', `${CORK}setTimeout(()=>{${THROW}},5)`],
    evalErrorStderr: true,
  },
  {
    label: 'corked-rejection',
    nodeArgv: ['-e', `${CORK}Promise.reject(new Error("boom"))`],
    evalErrorStderr: true,
  },
  {
    label: 'corked-next-tick',
    nodeArgv: ['-e', `${CORK}process.nextTick(()=>{${THROW}})`],
    evalErrorStderr: true,
  },
  { label: 'corked-print', nodeArgv: ['-p', `${CORK}queueMicrotask(()=>{${THROW}});42`] },
  {
    label: 'corked-write-lost',
    nodeArgv: ['-e', `${CORK}process.stderr.write("before\\n");queueMicrotask(()=>{${THROW}})`],
  },
  {
    label: 'corked-stack-getter-throws',
    nodeArgv: [
      '-e',
      `${CORK}queueMicrotask(()=>{throw Object.defineProperty(new Error("boom"),"stack",{get(){throw new Error("getter")}})})`,
    ],
  },
];

interface Outcome {
  label: string;
  stderr: string;
  frames: { stream: string; text: string }[];
}

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: sequential.length,
  nodeCliEval: { sequential },
  // A `stack` that throws leaves no place: rifty prints no `[eval]:1`, source line and `^`, corked
  // or not, on every path (`backlog/runtime-js/isolate-fatal-report-header`).
  nodeDeclared: (stdout) => {
    const outcomes = JSON.parse(stdout) as Outcome[];
    for (const row of outcomes) {
      if (row.label !== 'corked-stack-getter-throws') continue;
      row.stderr = row.stderr.slice(row.stderr.indexOf('\n\n') + 2);
      row.frames = row.frames.slice(row.frames.findIndex(({ text }) => text === '\n') + 1);
    }
    return `${JSON.stringify(outcomes, null, 2)}\n`;
  },
};

export default c;
