// `.bin/<command>` after each generated form: npm 11.21.3, rifty at a base commit, rifty at the tree.
// cd <rifty>; R=docs/backlog/npm-client/reference/launcher-claimants; TMPDIR as docs/process/rules/temp-files.md
// OUT=$TMPDIR/npm.json pnpm exec tsx $R/run.mts npm          (minutes; SHARD=0/2, 1/2 into two files; ONLY=<ids>)
// OUT=$TMPDIR/tree.json pnpm exec tsx $R/run.mts rifty
// OUT=$TMPDIR/base.json BASE=<commit> FILES='<changed product files>' \
//   NODE_OPTIONS=--import=$PWD/$R/over-base.mjs pnpm exec tsx $R/run.mts rifty
// node $R/table.mjs $TMPDIR/base.json $TMPDIR/tree.json $TMPDIR/npm.json [more npm files]
// An id: pair / shape / when the optional package fails / command (`W-…`: a required or optional script calls it).
// Shapes b*: that package bundles one that needs the twin; bfull, bnested: with it; bmissing: without it;
// bunlisted: without it, and `dependencies` does not name the bundled package.
import { readFileSync } from 'node:fs';

const [base, tree, ...npms] = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file)));
const npm = Object.assign({}, ...npms);
const ids = Object.keys(npm);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const asNpm = (of, id, key) => npm[id].every((step, i) => same(step[key], of[id][i]?.[key]));
const differ = (key) =>
  [base, tree].map((of) => ids.filter((id) => !asNpm(of, id, key)).length).join(' -> ');
const KEYS = ['exit', 'bin', 'seen'];

const lost = ids.filter((id) =>
  tree[id].some(({ exit, top }, i) => {
    const before = base[id][i];
    if (exit !== 'ok') return before.exit === 'ok';
    return before.top.some((name) => !top.includes(name));
  }),
);
const worse = ids.filter((id) => KEYS.some((key) => asNpm(base, id, key) && !asNpm(tree, id, key)));
const noCommand = ids.filter((id) =>
  npm[id].some(({ bin }, i) => bin && base[id][i].bin && !tree[id][i].bin),
);
const isPureSass = (of, id) =>
  /^sass\/(?!both|ownerGoes)/.test(id) &&
  of[id].some(({ bin, top }, i) => {
    const isAsked = top.some((name) => /^(opt-(?!self)|opt2|mid-)/.test(name));
    return bin === 'sass' && !isAsked && npm[id][i].bin !== 'sass';
  });
const pureSass = [base, tree].map((of) => ids.filter((id) => isPureSass(of, id)));
const byShape = (list) => {
  const counts = {};
  for (const id of list) {
    const shape = id.split('/').slice(0, 2).join('/');
    counts[shape] = (counts[shape] ?? 0) + 1;
  }
  return Object.entries(counts)
    .map(([shape, count]) => `\n     ${shape} ${count}`)
    .join('');
};

console.log(`forms ${ids.length}; rifty at the base -> at the tree
1. the install fails or a package is gone, not at the base: ${lost.length}${byShape(lost)}
   equal to npm at the base and not at the tree: ${worse.length}${byShape(worse)}
   npm and the base leave the command, the tree does not: ${noCommand.length}${byShape(noCommand)}
2. not as npm: who holds the command at the end ${differ('bin')}; exit ${differ('exit')}; what a script finds ${differ('seen')}
3. pure Sass nobody installed asks for, and npm has no such \`sass\`: ${pureSass.map((list) => list.length).join(' -> ')}${byShape(pureSass[1])}`);
