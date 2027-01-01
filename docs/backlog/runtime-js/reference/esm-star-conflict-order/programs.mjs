/** Programs by name, each on the files below; loads in turn, `a+b` together, `!` by `require()`. */
const FILES = {
  A: "export const x = 1, y = 'y';",
  B: 'export const x = 2;',
  C: 'export const x = 3;',
  AB: "export * from './A.mjs'; export * from './B.mjs';",
  ABC: "export * from './AB.mjs'; export * from './C.mjs';",
  side: "import './ABC.mjs';",
  other: "import { y } from './ABC.mjs';",
  K: "import { x } from './ABC.mjs'; export default x;",
  K2: "import { x } from './ABC.mjs'; export default x;",
  overK: "import k from './K.mjs'; export default k;",
  ns: "import * as ns from './ABC.mjs';",
  nsReexport: "export * as ns from './ABC.mjs';",
  nsFirst: "import './ns.mjs'; import k from './K.mjs'; export default k;",
  nsReexportFirst: "import './nsReexport.mjs'; import k from './K.mjs'; export default k;",
  nsLast: "import k from './K.mjs'; import './ns.mjs'; export default k;",
  tla: 'await 0;',
  waits: "import './ABC.mjs'; import './tla.mjs';",
  missing: "import { nope } from './A.mjs';",
  ringNs: "import './ringMissing.mjs'; import * as ns from './ABC.mjs';",
  ringMissing: "import './ringNs.mjs'; import { nope } from './A.mjs';",
  ringA: "export * from './AB.mjs'; export * from './ringC.mjs';",
  ringC: "export * from './ringA.mjs'; export * from './C.mjs';",
  ringK: "import { x } from './ringA.mjs'; export default x;",
  throws: "export * from './ABC.mjs'; throw new RangeError('boom');",
};

const PROGRAMS = [
  ['F17', 'side K'],
  ['F17', 'other K'],
  ['F17', '!side !K'],
  ['no earlier link', 'K'],
  ['no earlier link, a namespace made in it', 'nsFirst'],
  ['a namespace first', 'ABC K'],
  ['try 1: a namespace made in the same link', 'side nsFirst'],
  ['try 1: a namespace made in the same link', 'side nsReexportFirst'],
  ['try 1: a namespace made in the same link', '!side !nsFirst'],
  ['the asking module first', 'side nsLast'],
  ['try 1: import() after a refused require()', '!waits waits ABC K'],
  ['try 1: a namespace after a refusal', 'side K ABC K2'],
  ['try 1: a refused module, linked since by another graph', 'side K ABC overK K'],
  ['a refused module again', 'side K ABC K'],
  ['a circle of export *, a namespace of the other member', 'ringC ringK'],
  ['try 2: loads at once', 'side K+ABC'],
  ['try 2: loads at once', 'side overK+ABC'],
  ['try 2: loads at once', 'side K+!ABC'],
  ['loads at once, the namespace by import * as', 'side K+ns'],
  ['try 2: the same, the name one module further', 'side overK+ns'],
  ['loads at once, the namespace first', 'side ABC+K'],
  ['F17, an import() of it not done yet', 'side ABC+!K'],
  ['try 2: the same after another failure', 'side ABC+!missing+!K'],
  ['try 2: the same after another failure', 'side ns+!missing+!K'],
  ['try 2: a circle with a namespace that failed', 'side ringMissing K'],
  ['try 2: export * of it that threw, another failure', 'side throws missing K'],
];

/** @type {Record<string, string>} */
const files = {};
const programs = PROGRAMS.map(([why, steps], at) => {
  for (const [name, text] of Object.entries(FILES)) files[`p${at}/${name}.mjs`] = text;
  return { name: why, dir: `p${at}`, steps: steps.split(' ') };
});
export default { files, programs };
