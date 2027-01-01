// `.bin/<command>` after each generated form: npm 11.21.3, rifty at a base commit, rifty at the tree.
// cd <rifty>; R=docs/backlog/npm-client/reference/launcher-claimants; TMPDIR as docs/process/rules/temp-files.md
// OUT=$TMPDIR/npm.json pnpm exec tsx $R/run.mts npm          (minutes; SHARD=0/2, 1/2 into two files; ONLY=<ids>)
// OUT=$TMPDIR/tree.json pnpm exec tsx $R/run.mts rifty
// OUT=$TMPDIR/base.json BASE=<commit> FILES='<changed product files>' \
//   NODE_OPTIONS=--import=$PWD/$R/over-base.mjs pnpm exec tsx $R/run.mts rifty
// node $R/table.mjs $TMPDIR/base.json $TMPDIR/tree.json $TMPDIR/npm.json [more npm files]
// An id: pair / shape / when the optional package fails / command (`W-…`: a required or optional script calls it).
// Shapes b*: that package bundles one that needs the twin; bfull, bnested: with it; bmissing: without it;
// bunlisted: without it, and `dependencies` does not name the bundled package. binner: a required package bundles it,
// and it fails itself; bvia: the failed package only needs one that bundles; both without the twin.
// bpeer, bpeeropt: the failed package needs the twin itself, and the one it bundles has it as a peer, or an optional one.
import { readFileSync } from 'node:fs';

const [base, tree, ...npms] = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file)));
const npm = Object.assign({}, ...npms.map(({ forms }) => forms));
const ids = Object.keys(npm);
// A file cut short, or of other forms, would count as no difference.
for (const { of, forms } of [base, tree])
  if (
    Object.keys(forms).length !== ids.length ||
    ids.some((id) => forms[id]?.length !== npm[id].length)
  )
    throw new Error(`the forms of ${of} are not npm's`);
const steps = ids.flatMap((id) =>
  npm[id].map((left, i) => ({ id, npm: left, base: base.forms[id][i], tree: tree.forms[id][i] })),
);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isHeld = (bin) => bin !== null && !bin.startsWith('nothing');
/** Forms with such a step. */
const count = (test) => new Set(steps.filter(test).map(({ id }) => id));
const differ = (key) =>
  ['base', 'tree'].map((at) => count((s) => !same(s[at][key], s.npm[key])).size).join(' -> ');
const byShape = (found) => {
  const counts = {};
  for (const id of found) {
    const shape = id.split('/').slice(0, 2).join('/');
    counts[shape] = (counts[shape] ?? 0) + 1;
  }
  return Object.entries(counts)
    .map(([shape, n]) => `\n     ${shape} ${n}`)
    .join('');
};

const lost = count(
  (s) =>
    (s.base.exit === 'ok' && s.tree.exit !== 'ok') ||
    (s.tree.exit === 'ok' && s.base.top.some((name) => !s.tree.top.includes(name))),
);
const worse = count((s) =>
  ['exit', 'bin', 'seen'].some(
    (key) => same(s.base[key], s.npm[key]) && !same(s.tree[key], s.npm[key]),
  ),
);
const gone = count((s) => isHeld(s.npm.bin) && isHeld(s.base.bin) && !isHeld(s.tree.bin));
// Where the project itself asks for `sass` (both, ownerGoes), pure Sass is what it asked for.
const pure = ['base', 'tree'].map((at) =>
  count(
    (s) =>
      /^sass\/(?!(?:both|ownerGoes)\/)/.test(s.id) && s[at].bin === 'sass' && s.npm.bin !== 'sass',
  ),
);
console.log(`${[...new Set([base, tree, ...npms].map(({ of }) => of))].join('; ')}
forms ${ids.length}, in each every step; rifty at the base -> at the tree
1. the install fails or a package is gone, not at the base: ${lost.size}${byShape(lost)}
   equal to npm at the base and not at the tree: ${worse.size}${byShape(worse)}
   npm and the base have the command, the tree does not: ${gone.size}${byShape(gone)}
2. not as npm: who holds the command at the end ${differ('bin')}; exit ${differ('exit')}; what a script finds ${differ('seen')}
3. pure Sass where npm has another \`sass\` or none: ${pure.map(({ size }) => size).join(' -> ')}${byShape(pure[1])}`);
