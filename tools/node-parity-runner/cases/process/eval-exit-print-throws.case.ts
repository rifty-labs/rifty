/**
 * `-p` prints at `exit()`. One called before the loop's drain (a microtask, a tick) whose print
 * throws still ends the process, with the report of what the print threw.
 */
import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

const LOG_THROWS = 'console.log=()=>{throw new Error("log")};';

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
      'queueMicrotask(()=>process.exit(3));({[Symbol.for("nodejs.util.inspect.custom")](){throw new Error("inspect")}})',
    ],
  },
];

interface Outcome {
  stderr: string;
  frames: { stream: string; text: string }[];
  code: number | null;
}

/** The report's lines rifty prints: no place, the first frame alone. */
function withoutPlace(stderr: string): string {
  const report = stderr.slice(stderr.indexOf('\n\n') + 2).split('\n');
  return [...report.slice(0, 2), ...report.slice(report.indexOf(''))].join('\n');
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
