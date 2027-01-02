// What a background job prints, shown against the next line typed on its terminal: interactive bash
// on a pty (`background-output.py`). Cells by the axes of H93's table (backlog
// terminal/reference/background-output-kept/table.txt): when the job prints × stream × one job or two.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Rows } from './index.ts';

export interface Cell {
  /** Lines typed first, each starting a job. */
  readonly jobs: readonly string[];
  /** Seconds after a job line is typed before Ctrl+C. */
  readonly jobKey?: number;
  readonly next: string;
  /** Seconds after `next` is typed before Ctrl+C. */
  readonly key?: number;
  /** Seconds from the first job line to the end of the watch. */
  readonly watch: number;
}

// `$((1))`: the echo of a typed line never holds a token; none needs a word boundary (rifty's `^C` has no newline).
const job = (name: string, at: number, stream: string) =>
  `(sleep ${at}; echo JOB_${name}$((1))${stream === 'stderr' ? ' >&2' : ''}) &`;
const NEXT = {
  'prints during the next line': 'sleep 4; echo NEXT_$((1))',
  'prints after the next line': 'echo NEXT_$((1))',
  'prints after an empty Enter': '',
  'prints under `wait`': 'wait',
} as const;

export const CELLS: Readonly<Record<string, Cell>> = Object.fromEntries([
  ...Object.entries(NEXT).flatMap(([when, next]) =>
    ['stdout', 'stderr'].flatMap((stream) =>
      (['one job', 'two jobs at once'] as const).map((count) => [
        `${when} | ${stream} | ${count}`,
        {
          jobs:
            count === 'one job'
              ? [job('A', 2, stream)]
              : [job('A', 2, stream), job('B', 2.5, stream)],
          next,
          watch: 6,
        },
      ]),
    ),
  ),
  [
    'prints after Ctrl+C of the next line | stdout | one job',
    { jobs: [job('A', 2, 'stdout')], next: 'sleep 30', key: 0.5, watch: 6 },
  ],
  [
    'its own line ended by Ctrl+C, prints after the next line | stdout | one job',
    {
      jobs: [`${job('A', 2, 'stdout')} sleep 30`],
      jobKey: 0.5,
      next: 'echo NEXT_$((1))',
      watch: 6,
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

const DRIVER = fileURLToPath(new URL('./background-output.py', import.meta.url));

async function inBash(cell: Cell): Promise<string[]> {
  const run = promisify(execFile)('/usr/bin/python3', ['-I', DRIVER], { encoding: 'utf8' });
  run.child.stdin?.end(JSON.stringify(cell));
  const { text, marks } = JSON.parse((await run).stdout) as {
    text: string;
    marks: [number, number];
  };
  return shown(text, marks);
}

export const rows: Rows<string[]> = Object.fromEntries(
  Object.entries(CELLS).map(([name, cell]) => [name, () => inBash(cell)]),
);
