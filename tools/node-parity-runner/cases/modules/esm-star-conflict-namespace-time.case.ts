import type { ParityCase } from '../../src/types.ts';

/**
 * When a namespace settles a name two `export *` dispute (`esm-star-conflict-order`): V8 makes it of
 * an `import * as` target as soon as the importing module is linked, so modules later in the same
 * graph find the name; it stays made whatever fails to link afterwards, and an `import()` makes it
 * also of a module a refused `require()` read.
 */
const FILES = {
  'A.mjs': "export const x = 1, y = 'y';",
  'B.mjs': 'export const x = 2;',
  'C.mjs': 'export const x = 3;',
  'AB.mjs': "export * from './A.mjs'; export * from './B.mjs';",
  'T.mjs': "export * from './AB.mjs'; export * from './C.mjs';",
  'T2.mjs': "export * from './AB.mjs'; export * from './C.mjs';",
  'side.mjs': "import './T.mjs'; export default 'side';",
  'K.mjs': "import { x } from './T.mjs'; export default x;",
  'K2.mjs': "import { x } from './T.mjs'; export default x;",
  'KT2.mjs': "import { x } from './T2.mjs'; export default x;",
  'R.mjs': "export { x as default } from './T.mjs';",
  'F.mjs': "export * from './T.mjs';",
  'ns.mjs': "import * as ns from './T.mjs'; export default 'ns';",
  'nsReexport.mjs': "export * as ns from './T.mjs'; export default 'ns';",
  'nsOuter.mjs': "import * as ns from './F.mjs'; export default 'ns';",
  'nsDeep.mjs': "import './ns.mjs'; export default 'ns';",
  'tla.mjs': 'await 0;',
  'waits.mjs': "import './T.mjs'; import './tla.mjs'; export default 'waits';",
  'outerWaits.mjs': "export * from './T.mjs'; import './tla.mjs';",
  // `T` one `export *` further up.
  'sideF.mjs': "import './F.mjs'; export default 'side';",
  'KF.mjs': "import { x } from './F.mjs'; export default x;",
  // The disputing module has an `export * as` too.
  'named.mjs': "export * from './AB.mjs'; export * as all from './A.mjs';",
  'N.mjs': "export * from './named.mjs'; export * from './C.mjs';",
  'sideN.mjs': "import './N.mjs'; export default 'side';",
  'KN.mjs': "import { x } from './N.mjs'; export default x;",
  // `over` hides what `ring1` gives; `ring2` and `B` dispute it, seen only once the ring is round.
  'ring1.mjs': "export * from './ring2.mjs'; export * from './A.mjs';",
  'ring2.mjs': "export * from './ring1.mjs';",
  'over.mjs': "export * from './ring1.mjs'; export { x } from './B.mjs';",
  'ringB.mjs': "export * from './ring2.mjs'; export * from './B.mjs';",
  'O.mjs': "export * from './over.mjs'; export * from './ringB.mjs';",
  'sideO.mjs': "import './O.mjs'; export default 'side';",
  'KO.mjs': "import { x } from './O.mjs'; export default x;",
  'missing.mjs': "import { nope } from './A.mjs';",
  'nsMissing.mjs': "import './ns.mjs'; import { nope } from './A.mjs';",
  'nsFirst.mjs': "import './ns.mjs'; import k from './K.mjs'; export default k;",
  'nsReexportFirst.mjs': "import './nsReexport.mjs'; import k from './K.mjs'; export default k;",
  'nsOuterFirst.mjs': "import './nsOuter.mjs'; import k from './K.mjs'; export default k;",
  'nsDeepFirst.mjs': "import './nsDeep.mjs'; import k from './K.mjs'; export default k;",
  'nsThenReexport.mjs': "import './ns.mjs'; import v from './R.mjs'; export default v;",
  'nsThenOwn.mjs': "import './ns.mjs'; import { x } from './T.mjs'; export default x;",
  'nsLast.mjs': "import k from './K.mjs'; import './ns.mjs'; export default k;",
  'nsOwn.mjs': "import * as ns from './T.mjs'; import { x } from './T.mjs'; export default x;",
};

/** Loads in turn, each row on a graph of its own; `!`: by `require()`. */
const ROWS = [
  // In one graph, `T` linked before.
  'side nsFirst',
  'side nsReexportFirst',
  'side nsOuterFirst',
  'side nsDeepFirst',
  'side nsThenReexport',
  'side nsThenOwn',
  'side nsLast',
  'side nsOwn',
  '!side !nsFirst',
  '!side !nsLast',
  // No namespace: refused, wherever the dispute is.
  'sideF KF',
  'sideN KN',
  'sideO KO',
  // After a link that failed.
  'side K T K2',
  'side K ns K2',
  'side K nsFirst',
  'side T2 K KT2',
  'T missing K',
  'T K missing nsLast',
  'side nsMissing K',
  '!side !nsMissing K',
  'side missing K',
  'nsMissing side K',
  // After a `require()` refused for a top-level await.
  '!waits waits T K',
  '!waits side T K',
  '!waits waits K',
  'side !outerWaits K',
];

const files: Record<string, string> = {};
ROWS.forEach((_, at) => {
  for (const [file, text] of Object.entries(FILES)) files[`row${at}/${file}`] = text;
});

export default {
  kind: 'esm',
  setup: { files },
  code: `
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
for (const [at, row] of ${JSON.stringify(ROWS)}.entries()) {
  const got = [];
  for (const step of row.split(' ')) {
    const path = './row' + at + '/' + step.replace('!', '') + '.mjs';
    try {
      const ns = step.startsWith('!') ? require(path) : await import(path);
      got.push(ns.default ?? ns.x);
    } catch (error) {
      got.push(error.code ?? error.name);
    }
  }
  console.log(row, '->', ...got);
}
`,
} satisfies ParityCase;
