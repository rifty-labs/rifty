// usage: node compare.mjs <main.json> [<other.json> …] : each row in Node and in each tree, then the counts
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const split = (line) => line.lastIndexOf('undefined [');
// Exit, stdout, and of stderr the error, its code and a warning's code.
const result = (line) => {
  const [code, , out, err] = JSON.parse(line.slice(split(line) + 'undefined '.length));
  const told = err.filter((l) => /^\w*Error\b|^\s+(code|path|requestPath):|DEP0128/.test(l));
  return JSON.stringify([code, out, ...told]);
};
const trees = process.argv
  .slice(2)
  .map((file) => ({ name: basename(file, '.json'), ...JSON.parse(readFileSync(file, 'utf8')) }));
const [main] = trees;
const same = (tree, i) => result(tree.rifty[i]) === result(main.node[i]);
main.node.forEach((line, i) => {
  console.log(JSON.parse(line.slice(0, split(line))).join(' '));
  console.log(`  node: ${result(line)}`);
  for (const tree of trees)
    console.log(`  ${tree.name}: ${same(tree, i) ? 'as node' : result(tree.rifty[i])}`);
});
const rows = [...main.node.keys()];
for (const tree of trees) {
  const count = (test) => rows.filter(test).length;
  const better = count((i) => same(tree, i) && !same(main, i));
  const worse = count((i) => !same(tree, i) && same(main, i));
  console.log(
    `${tree.name}: as node ${count((i) => same(tree, i))} of ${rows.length}, better than ${main.name} ${better}, worse ${worse}`,
  );
}
