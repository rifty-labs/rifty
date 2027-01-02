// What a call costs with the stack free, the replica on a stub: the least of five rounds, ns. One line a run; take two trees in turn.
// TREE=<checkout> node --no-warnings --experimental-transform-types write-cost.mjs
const { TREE, load, replica } = await import('./lib.mjs');
const s = await load(TREE);
const b = new Uint8Array([1]);
const out = {};
for (let round = 0; round < 5; round++) {
  const { fs } = await replica(s, async () => {});
  fs.mkdirSync('/d', {});
  for (let n = 0; n < 500; n++) fs.writeFileSync(`/d/f${n}`, b);
  await fs.flush();
  const time = (k, f, N) => {
    const t = performance.now();
    for (let n = 0; n < N; n++) f(n);
    const v = ((performance.now() - t) * 1e6) / N;
    out[k] = Math.min(out[k] ?? 1e12, v);
  };
  time('overwrite', (n) => fs.writeFileSync(`/d/f${n % 500}`, b), 20000);
  await fs.flush();
  time('chmod', (n) => fs.chmodSync(`/d/f${n % 500}`, n & 1 ? 0o600 : 0o644), 20000);
  await fs.flush();
  time(
    'new+rm',
    (_n) => {
      fs.writeFileSync('/d/z', b);
      fs.rmSync('/d/z', {});
    },
    5000,
  );
  await fs.flush();
}
console.log(
  TREE.split('/').at(-1),
  Object.entries(out)
    .map(([k, v]) => `${k} ${Math.round(v)} ns`)
    .join(', '),
);
process.exit(0);
