// The same programs on several trees, the first one `main`: node --no-warnings programs-by-tree.mjs <probe|stand> <tree>...
// A flush() or a fence() that rejects has returned.
//   probe: seeds 1..900 of stall-masks-damage.mjs; stand: the 1 440 programs of disk-programs.mjs, without and with flush(), fence(), hold() near the end.
// Per tree, in programs: an op without its executor; the last flush() does not answer; silent: a change that an answer of flush() does not name, lost (in
// memory, not on the disk) or stays (on the disk, not in memory). Against main: calls that return there and throw a RangeError here, by height.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
const here = new URL('.', import.meta.url).pathname;
const [what, ...trees] = process.argv.slice(2);
const seeds = [1000, 2000, 3000]
  .flatMap((f) => Array.from({ length: 60 }, (_, n) => f + n))
  .concat(Array.from({ length: 180 }, (_, n) => 4000 + n));
const jobs =
  what === 'probe'
    ? Array.from({ length: 900 }, (_, n) => ['one', String(n + 1)])
    : ['calls', 'barriers'].flatMap((k) =>
        ['empty', 'image'].flatMap((d) => seeds.map((s) => [String(s), k, d])),
      );
const file = what === 'probe' ? 'stall-masks-damage.mjs' : 'disk-programs.mjs';
const name = (t) => t.split('/').at(-1);
const sum = {};
const add = (t, k, n = 1) => {
  sum[t] ??= {};
  sum[t][k] = (sum[t][k] ?? 0) + n;
};
const near = {};
const one = async (job) => {
  const group = what === 'probe' ? 'probe' : job[1];
  const all = [];
  for (const t of trees) {
    try {
      all.push(
        JSON.parse(
          (
            await run(
              process.execPath,
              [
                '--predictable',
                '--no-warnings',
                '--experimental-transform-types',
                here + file,
                ...job,
              ],
              { env: { ...process.env, TREE: t }, maxBuffer: 1 << 27 },
            )
          ).stdout,
        ),
      );
    } catch (_e) {
      all.push(null);
      add(`${group} ${name(t)}`, 'broken');
    }
  }
  all.forEach((x, i) => {
    if (!x) return;
    const t = `${group} ${name(trees[i])}`;
    add(t, 'programs');
    const mem = new Set(x.end.mem ?? x.memory.map((e) => e.slice(0, e.indexOf('='))));
    if (x.windows ?? x.window) add(t, 'op without its executor');
    if (x.end.flush === 'no answer') add(t, 'flush() does not answer');
    const sil = ['clean', 'named'].includes(x.end.flush) ? x.end.lost.filter((l) => !l.named) : [];
    if (sil.length) add(t, 'silent');
    if (sil.some((l) => mem.has(l.p))) add(t, 'silent lost');
    if (sil.some((l) => !mem.has(l.p))) add(t, 'silent stays');
    if (sil.some((l) => !l.threw)) add(t, 'silent, of a call that returned');
    if (i === 0 || !all[0]) return;
    const M = new Map(all[0].calls.filter((c) => c.n >= 0).map((c) => [c.n, c]));
    let k = 0;
    let returned = 0;
    let fsError = 0;
    let back = 0;
    for (const c of x.calls) {
      const m = M.get(c.n);
      if (!m) continue;
      if (m.other) {
        fsError++;
      } else if (!m.threw) {
        returned++;
        if (c.threw) {
          k++;
          const b = m.h < 62 ? '1-61' : m.h < 300 ? '62-299' : m.h < 820 ? '300-819' : '820+';
          near[t] ??= {};
          near[t][b] = (near[t][b] ?? 0) + 1;
        }
      } else if (!c.threw) back++;
    }
    add(t, 'calls that return on main', returned);
    add(t, 'of them throw here', k);
    add(t, 'calls that throw an fs error on main', fsError);
    if (back) add(t, 'calls that throw on main and return here', back);
    if (k) add(t, 'programs with such a call');
  });
};
const next = async () => {
  for (let j = jobs.shift(); j; j = jobs.shift()) await one(j);
};
await Promise.all(Array.from({ length: 6 }, next));
for (const t of Object.keys(sum).sort())
  console.log(
    t.padEnd(24),
    JSON.stringify(sum[t]),
    near[t] ? `by height ${JSON.stringify(near[t])}` : '',
  );
