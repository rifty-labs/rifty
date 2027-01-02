// A chain of 1000 directories removed 900 to 5000 frames above the end of the stack; the tree in memory only.
// TREE=<checkout> node --no-warnings --experimental-transform-types deep-tree.mjs
import { TREE, load, near } from './lib.mjs';
const { OpfsFsSync } = await load(TREE);
const res = {};
for (const h of [900, 1200, 1600, 2000, 2600, 3200, 4000, 5000]) {
  const fs = new OpfsFsSync({});
  fs.mkdirSync('/d', {});
  let p = '/d';
  for (let n = 0; n < 1000; n += 250) {
    p += '/a'.repeat(250);
    fs.mkdirSync(p, { recursive: true });
  }
  const e = near(h, [], () => fs.rmSync('/d', { recursive: true }));
  const left = fs.index.size - 1;
  const lists = fs.readdirSync('/').length;
  const key = `${e ? e.name : 'returns'}, readdir('/') lists ${lists}, in the index ${left === 0 ? 'none' : left === 1001 ? 'all' : 'a part'}`;
  res[key] = [...(res[key] ?? []), h];
}
console.log(TREE.split('/').at(-1));
for (const [k, v] of Object.entries(res)) console.log('  ', k, '| heights', v.join());
