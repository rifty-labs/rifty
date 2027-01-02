// What an interactive bash shows of a background job's output against the next line: bash 5.3.9
// on a pty (`background-output.py`). Cells by the axes of H93's table (backlog
// terminal/reference/background-output-kept/table.txt): when the job prints × stream × one job or two.
// Nothing is timed: a job prints once the file `go` is there, and then leaves one of its own.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Rows } from './index.ts';

/** `key` typed once the line has shown `after`. */
export interface Step {
  readonly after: string;
  readonly key: string;
}
export interface Cell {
  /** Lines typed first, each starting a job. */
  readonly jobs: readonly string[];
  readonly stream: 'stdout' | 'stderr';
  /** At the job's own line. */
  readonly jobStep?: Step;
  readonly next: string;
  readonly nextStep?: Step;
  /** `go` is made once `next` has ended; else `next` makes it. */
  readonly goAfter?: true;
  /** What the last job prints, and the file it leaves then. */
  readonly last: string;
  readonly left: string;
}

export const until = (file: string) => `until [ -e ${file} ]; do sleep 0.05; done`;
// `$((1))`: the echo of a typed line never holds a token; none needs a word boundary (rifty's `^C` has no newline).
const job = (name: string, waits: string, stream: string) =>
  `(${until(waits)}; echo JOB_${name}$((1))${stream === 'stderr' ? ' >&2' : ''}; touch ${name}) &`;
// The mark is the word of the one process the key ends: between two of a shell's commands `^C` may be lost, in bash too.
const RUNS = `sh -c 'echo UP_$((1)); exec sleep 30'`;
const CTRL_C: Step = { after: 'UP_1', key: '\x03' };
const ONE = { stream: 'stdout', goAfter: true, last: 'JOB_A1', left: 'A' } as const;

export const CELLS: Readonly<Record<string, Cell>> = Object.fromEntries([
  ...(['stdout', 'stderr'] as const).flatMap((stream) =>
    (['A', 'B'] as const).flatMap((left) => {
      const jobs = [job('A', 'go', stream), ...(left === 'B' ? [job('B', 'A', stream)] : [])];
      const cell = (when: string, next: string, goAfter?: true): [string, Cell] => [
        `${when} | ${stream} | ${left === 'A' ? 'one job' : 'two jobs at once'}`,
        { jobs, stream, next, last: `JOB_${left}1`, left, ...(goAfter && { goAfter }) },
      ];
      return [
        cell('prints during the next line', `touch go; ${until(left)}; echo NEXT_$((1))`),
        cell('prints after the next line', 'echo NEXT_$((1))', true),
        cell('prints after an empty Enter', '', true),
        cell('prints under `wait`', 'touch go; wait'),
      ];
    }),
  ),
  [
    'prints after Ctrl+C of the next line | stdout | one job',
    {
      ...ONE,
      jobs: [job('A', 'go', 'stdout')],
      next: RUNS,
      nextStep: CTRL_C,
    },
  ],
  [
    'its own line ended by Ctrl+C, prints after the next line | stdout | one job',
    {
      ...ONE,
      jobs: [`${job('A', 'go', 'stdout')} ${RUNS}`],
      jobStep: CTRL_C,
      next: 'echo NEXT_$((1))',
    },
  ],
]);

/** Each token shown, in order, and whether before the next line was typed, while it ran or after. */
export function shown(text: string, marks: readonly [typed: number, ended: number]): string[] {
  return [...text.matchAll(/(?:JOB_[AB]|NEXT_)1/g)].map(
    ({ 0: token, index }) =>
      `${token} ${index < marks[0] ? 'before' : index < marks[1] ? 'while' : 'after'}`,
  );
}

/** A job prints with no line end while `cat` reads; then a tab is typed there and rubbed out. */
export const RUBBED = 'a tab rubbed out after what a job printed on the row';
export const RUBBED_CELL: Cell = {
  // It lives on while the keys are typed: an ended one's `Done` would come on the row.
  jobs: [`(${until('go')}; printf JOB_A$((1)); ${until('typed')}; touch A) &`],
  stream: 'stdout',
  next: `touch go; cat; touch typed; ${until('A')}`,
  nextStep: { after: 'JOB_A1', key: 'a\tb\x7f\x7f\r\x04' },
  last: 'JOB_A1',
  left: 'A',
};
/** The bytes that echo the keys, up to Enter. */
export const rubbed = (text: string): string[] => [/JOB_A1([^\r\n]*)/.exec(text)?.[1] ?? text];

const DRIVER = fileURLToPath(new URL('./background-output.py', import.meta.url));

async function inBash(cell: Cell): Promise<{ text: string; marks: [number, number] }> {
  const run = promisify(execFile)('/usr/bin/python3', ['-I', DRIVER], { encoding: 'utf8' });
  run.child.stdin?.end(JSON.stringify(cell));
  return JSON.parse((await run).stdout);
}

export const rows: Rows<string[]> = {
  ...Object.fromEntries(
    Object.entries(CELLS).map(([name, cell]) => [
      name,
      async () => {
        const { text, marks } = await inBash(cell);
        return shown(text, marks);
      },
    ]),
  ),
  [RUBBED]: async () => rubbed((await inBash(RUBBED_CELL)).text),
};
