// Probe, not a lane test. Which Node outcomes measured by `oracles.mts` would red the no-COI verdict by
// themselves. rifty's side is taken as when green: its exact pin, else (pin "node" and the others) the row's
// modal Node outcome over all given files. The real `nodeFileVerdict` judges; an assertion it records = a
// red caused by Node. One line per file, then the rows. Usage (repo root):
//   pnpm exec tsx docs/backlog/toolchain-build/reference/node-file-oracles-at-once/verdicts.mts <result.json>...
// `fs-rm-recursive-watch` is left out (its case and pin change in #2358).
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import {
  type NodeFileOutcome,
  builtinPrograms,
  entryPrograms,
  fatalPrograms,
  nodeFilePins,
  nodeFileVerdict,
} from '../../../../../tests/browser-unit/fixtures/node-file-programs.ts';
import {
  stackHookFatalPrograms,
  stackHookPrograms,
  stackHookRealmPrograms,
} from '../../../../../tests/browser-unit/fixtures/stack-hook-programs.ts';

const programs = new Map(
  [
    ...entryPrograms,
    ...builtinPrograms,
    ...stackHookPrograms,
    ...fatalPrograms,
    ...stackHookFatalPrograms,
    ...stackHookRealmPrograms,
  ].map((p) => [p.name, p]),
);
const LEFT_OUT = 'fs-rm-recursive-watch';
type Result = {
  N: number;
  R: number;
  seconds: number[];
  all: Record<string, Record<string, number>>;
};
const results = process.argv.slice(2).map((f) => {
  const r = JSON.parse(readFileSync(f, 'utf8')) as Result;
  delete r.all[LEFT_OUT];
  return { file: f, ...r };
});
console.log(`left out: ${LEFT_OUT}`);
/** The only normalization added here: the pid in Node's warnings (`(node:1234)`) differs per process. */
const pidless = (k: string) => k.replace(/\(node:\d+\)/g, '(node:PID)');

// Modal Node outcome per row over every file.
const totals = new Map<string, Map<string, number>>();
for (const r of results)
  for (const [name, m] of Object.entries(r.all))
    for (const [k, c] of Object.entries(m)) {
      const t = totals.get(name) ?? new Map<string, number>();
      t.set(k, (t.get(k) ?? 0) + c);
      totals.set(name, t);
    }
const modal = new Map(
  [...totals].map(([name, t]) => [name, [...t].sort((a, b) => b[1] - a[1])[0]?.[0] as string]),
);

function failures(name: string, expected: NodeFileOutcome): string[] {
  const program = programs.get(name);
  if (!program) return [`no program ${name}`];
  const pin = nodeFilePins['no-COI'][name];
  const actual = (
    typeof pin === 'object' ? pin : JSON.parse(modal.get(name) as string)
  ) as NodeFileOutcome;
  const failed: string[] = [];
  const assert = (received: unknown, message?: string) => ({
    toEqual: (e: unknown) => void (isDeepStrictEqual(received, e) || failed.push(message ?? '?')),
    toContain: (e: unknown) =>
      void ((received as unknown[]).includes(e) || failed.push(message ?? '?')),
    not: {
      toEqual: (e: unknown) =>
        void (isDeepStrictEqual(received, e) && failed.push(`NOT ${message ?? '?'}`)),
    },
  });
  try {
    nodeFileVerdict(assert, 'no-COI', { program, expected, actual });
  } catch (error) {
    failed.push(`throws ${(error as Error).message}`);
  }
  return failed;
}

for (const r of results) {
  const sorted = [...r.seconds].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const rows: {
    name: string;
    pin: string;
    varying: boolean;
    redRounds: number;
    kinds: string[];
  }[] = [];
  for (const [name, m] of Object.entries(r.all)) {
    const pin = nodeFilePins['no-COI'][name];
    let redRounds = 0;
    const kinds = new Set<string>();
    for (const [k, c] of Object.entries(m)) {
      const f = failures(name, JSON.parse(k) as NodeFileOutcome);
      if (f.length > 0) {
        redRounds += c;
        for (const x of f) kinds.add(x);
      }
    }
    const varying = Object.keys(m).length > 1;
    if (varying || redRounds > 0)
      rows.push({
        name,
        pin: typeof pin === 'object' ? 'exact' : String(pin),
        varying,
        redRounds,
        kinds: [...kinds],
      });
  }
  const exactEqualsNode = rows.filter(
    (x) => x.pin === 'exact' && x.kinds.some((k) => k.startsWith('NOT ')),
  );
  const racing = rows.filter(
    (x) => x.varying && new Set(Object.keys(r.all[x.name] ?? {}).map(pidless)).size > 1,
  );
  console.log(
    [
      r.file.split('/').pop(),
      `N=${r.N === 0 ? 'all' : r.N}`,
      `R=${r.R}`,
      `rows=${Object.keys(r.all).length}`,
      `median_s=${median?.toFixed(1)}`,
      `rows_gt1_outcome=${rows.filter((x) => x.varying).length}`,
      `rows_gt1_outcome_pid_aside=${racing.length}`,
      `rows_red_by_node=${rows.filter((x) => x.redRounds > 0).length}`,
      `exact_pin_equals_node_rounds=${exactEqualsNode.reduce((a, x) => a + x.redRounds, 0)}`,
    ].join(' '),
  );
  for (const x of rows)
    console.log(
      `  ${x.name} pin=${x.pin} gt1=${x.varying} red_rounds=${x.redRounds} ${x.kinds.join('; ')}`,
    );
}
