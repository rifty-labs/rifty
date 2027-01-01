/**
 * `-p` prints at `exit()`. One called before the loop's drain (a microtask, a tick) whose print
 * throws still ends the process, with the report of what the print threw.
 */
import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

/** rifty's own frames count in the default 10 (`backlog/runtime-js/isolate-error-stack-runtime-frames`). */
const LIMIT = 'Error.stackTraceLimit=50;';
const LOG_THROWS = `${LIMIT}console.log=()=>{throw new Error("log")};`;

const sequential: readonly NodeCliEvalInvocation[] = [
  {
    label: 'exit-in-microtask',
    nodeArgv: ['-p', `${LOG_THROWS}queueMicrotask(()=>process.exit(0));42`],
  },
  {
    label: 'exit-in-next-tick',
    nodeArgv: ['-p', `${LOG_THROWS}process.nextTick(()=>process.exit(0));42`],
  },
  {
    label: 'inspect-throws',
    nodeArgv: [
      '-p',
      `${LIMIT}queueMicrotask(()=>process.exit(3));({[Symbol.for("nodejs.util.inspect.custom")](){throw new Error("inspect")}})`,
    ],
  },
];

interface Outcome {
  stderr: string;
  frames: { stream: string; text: string }[];
  code: number | null;
}

/** As rifty prints it: no place, no Node-internal frame. */
function withoutPlace(stderr: string): string {
  return stderr.slice(stderr.indexOf('\n\n') + 2).replace(/^ {4}at .*\(?node:.*\n/gmu, '');
}

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: sequential.length,
  nodeCliEval: { sequential },
  // Node keeps `exit()`'s status, rifty ends with 1 (`backlog/runtime-js/node-eval-exit-before-drain`),
  // and names no place (`backlog/runtime-js/isolate-fatal-report-header`).
  nodeDeclared: (stdout) => {
    const outcomes = JSON.parse(stdout) as Outcome[];
    for (const row of outcomes) {
      row.code = 1;
      row.stderr = withoutPlace(row.stderr);
      row.frames = row.stderr.split(/(?<=\n)/u).map((text) => ({ stream: 'stderr', text }));
    }
    return `${JSON.stringify(outcomes, null, 2)}\n`;
  },
};

export default c;
