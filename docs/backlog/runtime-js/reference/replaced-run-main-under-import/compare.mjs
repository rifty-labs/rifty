// usage: node compare.mjs <main.json> [<other.json> …] : rows as Node, rows worse than the first tree
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const split = (line) => line.lastIndexOf('undefined [');
// Exit, stdout, and of stderr the error and its code.
const result = (line) => {
  const row = JSON.parse(line.slice(split(line) + 'undefined '.length));
  row[3] = row[3].filter((l) => /Error\b|^\s+code:/.test(l));
  return JSON.stringify(row);
};
const trees = process.argv
  .slice(2)
  .map((file) => ({ name: basename(file, '.json'), ...JSON.parse(readFileSync(file, 'utf8')) }));
const [main] = trees;
const rows = main.node.map((line, i) => ({ line, i })).filter(({ line }) => line !== '');
const same = (tree, { line, i }) => result(tree.rifty[i]) === result(line);
for (const tree of trees) {
  const worse = rows.filter((row) => same(main, row) && !same(tree, row));
  console.log(
    `${tree.name}: as Node ${rows.filter((row) => same(tree, row)).length} of ${rows.length}, worse ${worse.length}`,
  );
  for (const { line } of worse)
    console.log(`  ${JSON.parse(line.slice(0, split(line))).join(' ')}`);
}
