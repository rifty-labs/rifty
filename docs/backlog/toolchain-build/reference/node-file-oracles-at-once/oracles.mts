// G89 probe: the no-COI node-file-parity oracle phase (the spec's program list) with at most N oracles at once
// (N=0: all at once, as `Promise.all` in tests/no-coi/node-file-parity.spec.ts). Repeats R times; per row the
// distinct normalized Node outcomes (`nodeFileExpected`). Usage (worktree root):
//   pnpm exec tsx <this> <N> <R> <out.json>
import { writeFileSync } from 'node:fs';
import {
  builtinPrograms,
  entryPrograms,
  fatalPrograms,
  nodeFileExpected,
  runNodeFileOracle,
} from '../../../../../tests/browser-unit/fixtures/node-file-programs.ts';
import {
  stackHookFatalPrograms,
  stackHookPrograms,
  stackHookRealmPrograms,
} from '../../../../../tests/browser-unit/fixtures/stack-hook-programs.ts';
import { noCoiNeverEnding } from '../../../../../tests/browser-unit/fixtures/unsettled-tla-programs.ts';

const programs = [
  ...entryPrograms.filter((program) => !noCoiNeverEnding.has(program.name)),
  ...builtinPrograms,
  ...stackHookPrograms,
  ...fatalPrograms,
  ...stackHookFatalPrograms,
  ...stackHookRealmPrograms,
];
const [nArg, rArg, out] = process.argv.slice(2);
const N = Number(nArg);
const R = Number(rArg);

async function limited<T>(items: readonly T[], n: number, f: (item: T) => Promise<unknown>) {
  if (n === 0) return Promise.all(items.map(f));
  const results: unknown[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const at = next++;
        results[at] = await f(items[at] as T);
      }
    }),
  );
  return results;
}

const outcomes = new Map<string, Map<string, number>>();
const seconds: number[] = [];
for (let r = 0; r < R; r++) {
  const t0 = performance.now();
  const oracles = (await limited(programs, N, (p) => runNodeFileOracle(p))) as Awaited<
    ReturnType<typeof runNodeFileOracle>
  >[];
  seconds.push((performance.now() - t0) / 1000);
  programs.forEach((p, i) => {
    const o = oracles[i];
    if (!o) return;
    const key = JSON.stringify(nodeFileExpected(o));
    const m = outcomes.get(p.name) ?? new Map<string, number>();
    m.set(key, (m.get(key) ?? 0) + 1);
    outcomes.set(p.name, m);
  });
  process.stderr.write(`round ${r + 1}/${R}: ${seconds.at(-1)?.toFixed(1)} s\n`);
}
const all = Object.fromEntries([...outcomes].map(([name, m]) => [name, Object.fromEntries(m)]));
const varying = [...outcomes]
  .filter(([, m]) => m.size > 1)
  .map(([name, m]) => ({
    name,
    outcomes: [...m].map(([k, c]) => ({ count: c, outcome: JSON.parse(k) })),
  }));
writeFileSync(
  out,
  JSON.stringify(
    { node: process.version, N, R, programs: programs.length, seconds, varying, all },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({
    N,
    R,
    programs: programs.length,
    seconds,
    varying: varying.map((v) => [v.name, v.outcomes.map((o) => o.count)]),
  }),
);
