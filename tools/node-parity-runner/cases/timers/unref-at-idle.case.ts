/**
 * An unref'd timer runs only while the loop is held: one that comes due after the loop's last release
 * never runs, though rifty still confirms the loop idle for two host tasks (#935); one already due at
 * that release runs as on `main` (no row: `backlog/runtime-js/unref-timer-release-pass`). Every due
 * time sits ≥2× from the release that decides it, so no answer hangs on a real ms. A ref'd handle that
 * outlives its due time, a revived loop (a rejection handler arms a ref'd timer) or `ref()` runs it;
 * so does the timers pass after the immediate or I/O callback that released the loop and its jobs. No row writes
 * output in that callback or in the last ref'd one (an `'exit'` listener prints instead): Node may then
 * run an unref'd timer armed in it or due just after (its pipe write, a late pass), rifty only on a ms
 * boundary.
 * Rows are deterministic in Node 24.16.0 (30 of 30 runs each).
 */
import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

const OUT = "const out=s=>process.stdout.write(s+'\\n');";
const BUSY = 'const busy=ms=>{const e=Date.now()+ms;while(Date.now()<e);};';

function row(label: string, source: string, fatal = false): NodeCliEvalInvocation {
  return {
    label,
    nodeArgv: ['-e', `${OUT}${BUSY}${source}`],
    ...(fatal ? { evalErrorStderr: true } : {}),
  };
}

const invocations: readonly NodeCliEvalInvocation[] = [
  // Due 20 ms after the release that ends the loop: never run.
  row('idle-timeout', "setTimeout(()=>out('U'),20).unref()"),
  row('idle-interval', "const t=setInterval(()=>{out('U');clearInterval(t)},20).unref()"),
  row('promise-job', "Promise.resolve().then(()=>setTimeout(()=>out('U'),20).unref())"),
  row(
    'last-ref-callback',
    "const a=[];process.on('exit',()=>out(a.join(' ')));setTimeout(()=>{a.push('R');setTimeout(()=>a.push('U'),0).unref()},1)",
  ),
  row('exit-listener', "process.on('exit',()=>setTimeout(()=>out('U'),0).unref())"),
  // Released by an immediate or I/O callback: Node's timers pass after it reads the time after its
  // jobs; one due before then runs.
  row('immediate-busy-past-due', "setImmediate(()=>{setTimeout(()=>out('U'),1).unref();busy(10)})"),
  row(
    'immediate-job-busy-past-due',
    "setImmediate(()=>{setTimeout(()=>out('U'),1).unref();queueMicrotask(()=>busy(10))})",
  ),
  row('pending-busy-immediate', "setTimeout(()=>out('U'),2).unref();setImmediate(()=>busy(20))"),
  row(
    'fs-busy-past-due',
    "require('fs').readFile('.',()=>{setTimeout(()=>out('U'),1).unref();busy(10)})",
  ),
  row(
    'fs-job-busy-past-due',
    "require('fs').readFile('.',()=>{setTimeout(()=>out('U'),1).unref();queueMicrotask(()=>busy(10))})",
  ),
  row('entry-throws', "setTimeout(()=>out('U'),0).unref();throw new Error('a')", true),
  // Held: a ref'd timer outlives the due time, `ref()` undoes `unref()`, a revived loop.
  row('ref-outlives', "setTimeout(()=>out('U'),1).unref();setTimeout(()=>out('R'),10)"),
  // Both due before the loop's first pass: that pass runs both.
  row('same-pass', "setTimeout(()=>out('R'),1);setTimeout(()=>out('U'),3).unref();busy(10)"),
  row('unref-ref', "const t=setTimeout(()=>out('U'),1);t.unref();t.ref()"),
  row(
    'revived',
    "setTimeout(()=>out('U'),0).unref();process.on('unhandledRejection',()=>setTimeout(()=>out('R'),5));Promise.reject(1)",
  ),
  row(
    'revived-0',
    "setTimeout(()=>out('U'),0).unref();process.on('unhandledRejection',()=>setTimeout(()=>out('R'),0));Promise.reject(1)",
  ),
];

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: invocations.length,
  nodeCliEval: { sequential: invocations },
};

export default c;
