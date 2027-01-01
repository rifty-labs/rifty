import type { ParityCase } from '../../src/types.ts';

/**
 * A name two `export *` dispute, asked after another load of the graph. V8 adds a star's names to
 * a module's table only when a namespace is made (`Module::GetModuleNamespace`), dropping the
 * disputed ones: a linked graph no namespace was made of still refuses the name. Every shape ×
 * earlier load × later ask × caller, each in its own directory; the later ask twice.
 */
const LEAVES = {
  'A.mjs': "export const x = 1, y = 'y'; export default 'dA';",
  'B.mjs': "export const x = 2; export default 'dB';",
  'C.mjs': "export const x = 3; export default 'dC';",
  'AB.mjs': "export * from './A.mjs'; export * from './B.mjs';",
};
const OVER_AB = "export * from './AB.mjs'; export * from './C.mjs';";

/** Its files; `inner`: a module the target reaches by `export *`; `name`: the one asked. */
const SHAPES = {
  first: { name: 'x', inner: 'A', T: "export * from './A.mjs'; export * from './B.mjs';" },
  second: { name: 'x', inner: 'AB', T: OVER_AB },
  diamond: {
    name: 'x',
    inner: 'D1',
    T: "export * from './D1.mjs'; export * from './D2.mjs';",
    'D1.mjs': "export * from './A.mjs';",
    'D2.mjs': "export * from './A.mjs';",
  },
  local: { name: 'x', inner: 'AB', T: `${OVER_AB} export const x = 9;` },
  named: { name: 'x', inner: 'AB', T: `${OVER_AB} export { x } from './A.mjs';` },
  default: { name: 'default', inner: 'AB', T: OVER_AB },
  cycle: {
    name: 'x',
    inner: 'AB',
    T: "export * from './AB.mjs'; export * from './U.mjs';",
    'U.mjs': "export * from './T.mjs'; export * from './C.mjs';",
  },
} as const;

/** What loads first, in turn: a file's text, or what to load and print of it. */
const PRIORS = {
  none: [],
  side: ["import './T.mjs'; export default 'ok';"],
  nsStatic: ["import * as ns from './T.mjs'; export default 'ok';"],
  nsReexport: ["export * as ns from './T.mjs'; export default 'ok';"],
  nsDynRead: ['T.mjs keys'],
  nsDynNoRead: ['T.mjs none'],
  nsOuter: ["export * from './T.mjs'; export default 'ok';"],
  sideThenNs: ["import './T.mjs'; export default 'ok';", 'T.mjs none'],
  other: ["import { y } from './T.mjs'; export default y;"],
  sideInner: ["import './I.mjs'; export default 'ok';"],
  nameInner: ["import { N as v } from './I.mjs'; export default v;"],
} as const;

/** What asks for the name later: its file(s); `get` reads the answer off what the entry loads. */
const CONSUMERS = {
  static: { 'K.mjs': "import { N as v } from './T.mjs'; export default v;" },
  dynamic: { get: 'T.mjs' },
  reexport: {
    'R.mjs': "export { N as v } from './T.mjs';",
    'K.mjs': "import { v } from './R.mjs'; export default v;",
  },
  star4: {
    'F.mjs': "export * from './T.mjs';",
    'K.mjs': "import { N as v } from './F.mjs'; export default v;",
  },
  nsRead: { 'K.mjs': "import * as ns from './T.mjs'; export default ns[N];" },
} as const;

const files: Record<string, string> = {};
const cells: [string, string[], string][] = [];
for (const [shape, { name, inner, ...own }] of Object.entries(SHAPES)) {
  const quoted = JSON.stringify(name);
  const fill = (text: string) =>
    text.replaceAll('N as v', `${name} as v`).replaceAll('ns[N]', `ns[${quoted}]`);
  for (const [prior, priorSteps] of Object.entries(PRIORS)) {
    for (const [consumer, consumerFiles] of Object.entries(CONSUMERS)) {
      for (const caller of ['esm', 'cjs']) {
        const dir = `${shape}-${prior}-${consumer}-${caller}`;
        const put = (file: string, text: string) => {
          files[`${dir}/${file === 'T' ? 'T.mjs' : file}`] = text;
        };
        for (const [file, text] of Object.entries({ ...LEAVES, ...own })) put(file, text);
        const first = priorSteps.map((step, at) => {
          if (!step.includes('export')) return step;
          put(`P${at}.mjs`, fill(step).replace('./I.mjs', `./${inner}.mjs`));
          return `P${at}.mjs`;
        });
        let last = 'K.mjs';
        for (const [file, text] of Object.entries(consumerFiles))
          if (file === 'get') last = `${text} .${name}`;
          else put(file, fill(text));
        cells.push([dir, first, last]);
      }
    }
  }
}

export default {
  kind: 'esm',
  setup: { files },
  code: `
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const cells = ${JSON.stringify(cells)};
const show = (error) => error.name;
async function load(dir, what, caller) {
  const [file, read] = what.split(' ');
  const path = './' + dir + '/' + file;
  try {
    const ns = caller === 'cjs' ? require(path) : await import(path);
    if (read === 'keys') return Object.keys(ns).join('+');
    if (read === 'none') return 'ok';
    if (read) return String(ns[read.slice(1)]);
    return String(ns.default);
  } catch (error) {
    return show(error);
  }
}
for (const [dir, first, last] of cells) {
  const caller = dir.slice(dir.lastIndexOf('-') + 1);
  const prior = [];
  for (const step of first) prior.push(await load(dir, step, caller));
  const once = await load(dir, last, caller);
  // Node refuses a second require() of a module that failed to link (backlog runtime-js/esm-module-job-graph-parity residual 4).
  const again = caller === 'esm' ? await load(dir, last, caller) : '';
  console.log(dir, prior.join('/') || '-', once, again);
}
`,
} satisfies ParityCase;
