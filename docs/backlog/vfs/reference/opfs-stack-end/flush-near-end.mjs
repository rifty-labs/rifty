// flush() itself called near the end of the stack, the replica, code not run yet: two writes in one turn, the first `plain` or a `window` op (its save's
// promise got no executor), then that flush(), 1, 4, 7, ... frames above the end; then, the stack free: flush, `/later`, flush. By outcome: how many heights.
// TREE=<checkout> node --no-warnings --experimental-transform-types flush-near-end.mjs <window|plain>
import { registerHooks } from 'node:module';
import { TREE, load, near, replica, turns, unnamed } from './lib.mjs';
registerHooks({
  resolve(s, c, next) {
    const f = next(s, c);
    const k = /\?copy=\d+$/.exec(c.parentURL ?? '');
    return k && f.url.startsWith('file:') && !f.url.includes('?') ? { ...f, url: f.url + k[0] } : f;
  },
});
process.on('unhandledRejection', () => {});
process.on('uncaughtException', () => {});
const b = new Uint8Array([7]);
const sum = {};
const arm = process.argv[2];
const ans = async (p, ms = 120) => {
  let v;
  p.then(
    (g) => {
      v = g;
    },
    (e) => {
      v = { rejects: e.name };
    },
  );
  await turns(20);
  for (const end = performance.now() + ms; performance.now() < end && !v; ) await turns(1);
  return v;
};
const say = async (x) => {
  const r = await ans(x.fs.flush());
  if (!r) return 'no answer';
  if (r.rejects) return 'rejects';
  return `${r.total} failures, unnamed ${(await unnamed(x, r)).join() || '-'}`;
};
let t = 0;
for (let h = 1; h < 700; h += 3) {
  const s = await load(TREE, `?copy=${++t}`);
  const x = await replica(s, async () => {});
  const { fs } = x;
  const win = () =>
    [...fs.scheduler.pending.values()].filter((o) => o.settleOp === undefined).length;
  if (arm === 'window') {
    for (let k = 500; k < 620 && fs.scheduler.idle; k++)
      near(k, [], () => fs.writeFileSync('/x', b));
    if (win() !== 1) {
      sum['no window'] = (sum['no window'] ?? 0) + 1;
      continue;
    }
  } else fs.writeFileSync('/x', b);
  fs.writeFileSync('/y', b);
  let p;
  near(h, [], () => {
    p = fs.flush();
  });
  p?.catch(() => {});
  const f1 = await say(x);
  try {
    fs.writeFileSync('/later', b);
  } catch {}
  const f2 = await say(x);
  const d = [...(await x.onDisk()).keys()].join() || '-';
  const k = `flush ${f1} | after /later: ${f2} | disk ${d}`;
  sum[k] = [...(sum[k] ?? []), h];
}
console.log('##', TREE, arm);
for (const [k, v] of Object.entries(sum))
  console.log(`  ${v.length ?? v}x ${k} [${v.slice?.(0, 6) ?? ''}]`);
process.exit(0);
