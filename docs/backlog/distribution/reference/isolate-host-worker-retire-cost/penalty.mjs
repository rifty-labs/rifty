import { readdirSync } from 'node:fs';
// What a cold / waiting / short-waiting call costs (one at a time): its median minus the same block's plain warm median
// of its row, pooled per variant: `node penalty.mjs <plan out dir>`.
import { block } from './analyze.mjs';
const dir = process.argv[2];
const groups = {};
for (const d of readdirSync(dir)
  .filter((d) => /-c1$/.test(d))
  .sort()) {
  const r = block(`${dir}/${d}`);
  const name = d.split('-').slice(1, -2).join('-');
  // Per call class: its median minus the same block's plain median of the row.
  for (const ks of Object.values(r.classes)) {
    const base = ks.plain?.median;
    if (!base) continue;
    for (const k of ['cold', 'wait', 'short']) {
      if (!ks[k]) continue;
      groups[name] ??= {};
      groups[name][k] ??= [];
      groups[name][k].push(...Array(ks[k].n).fill(ks[k].median - base));
    }
  }
}
const med = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
};
for (const [n, g] of Object.entries(groups))
  console.log(
    n,
    Object.entries(g)
      .map(
        ([k, xs]) =>
          `${k} n${xs.length} +${Math.round(med(xs))} [${Math.round(Math.min(...xs))}…${Math.round(Math.max(...xs))}]`,
      )
      .join('; '),
  );
