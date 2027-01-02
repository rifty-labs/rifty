/**
 * From the root: `node_modules/.bin/tsx <this> [<tree>]`. Rows beside residual 3 that `programs.mjs` cannot
 * write (an entry module, a CommonJS cycle, loads between a failed one), found by the second review of #2294:
 * each on Node (twice) and on a tree (default this one), `row | Node | rifty`.
 */
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const tree = resolve(
  process.argv[2] ?? resolve(fileURLToPath(import.meta.url), '../../../../../..'),
);
const FILES: Record<string, string> = {
  'A.mjs': 'export const x = 1;',
  'B.mjs': 'export const x = 2;',
  'C.mjs': 'export const x = 3;',
  'AB.mjs': "export * from './A.mjs'; export * from './B.mjs';",
  'ABC.mjs': "export * from './AB.mjs'; export * from './C.mjs';",
  'side.mjs': "import './ABC.mjs';",
  'K.mjs': "import { x } from './ABC.mjs'; export default x;",
  'ns.mjs': "import * as ns from './ABC.mjs'; export default 'ns';",
  'missing.mjs': "import { nope } from './A.mjs';",
  'Cthrow.mjs': "export const x = 3; throw new Error('boom');",
  'ABCthrow.mjs': "export * from './AB.mjs'; export * from './Cthrow.mjs';",
  'nsThrow.mjs': "import * as ns from './ABCthrow.mjs'; export default 'ns';",
  'Kthrow.mjs': "import { x } from './ABCthrow.mjs'; export default x;",
  'cyc.cjs': "require('./cyc.mjs');",
  'cyc.mjs': "import * as ns from './ABC.mjs'; import './cyc.cjs';",
};
const head = `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const got = [];
const show = (v) => (v && typeof v === 'object' ? ('default' in v ? String(v.default) : 'ns') : String(v));
const fail = (e) => e.code ?? e.name;
const im = (p) => import(p).then(show, fail);
const rq = (p) => { try { return show(require(p)); } catch (e) { return fail(e); } };
`;
const ROWS: Record<string, string> = {
  // a module linked, not evaluated yet, when another link fails
  'ns+missing+K at once':
    'got.push(...(await Promise.all([im("./ns.mjs"), im("./missing.mjs"), im("./K.mjs")])));',
  'import(ns), require(missing), import(K)':
    'const a = im("./ns.mjs"); got.push(rq("./missing.mjs")); const b = im("./K.mjs"); got.push(await a, await b);',
  // a module that failed in evaluation, then another link fails
  'nsThrow, missing, Kthrow in turn':
    'for (const p of ["./nsThrow.mjs", "./missing.mjs", "./Kthrow.mjs"]) got.push(await im(p));',
  'ABCthrow, Kthrow in turn':
    'for (const p of ["./ABCthrow.mjs", "./Kthrow.mjs"]) got.push(await im(p));',
  // the entry module itself `export *` of ABC
  'entry export * from ABC, import(K) in its body':
    'got.push(await im("./K.mjs"));\nexport * from "./ABC.mjs";',
  'the same, import(K) in a timer after the entry ran':
    'setTimeout(async () => { console.log(await im("./K.mjs")); });\nexport * from "./ABC.mjs";',
  // CommonJS and ES module in a cycle, the ES one with import * as ABC
  'require(cyc.cjs), then import(K)': 'got.push(rq("./cyc.cjs")); got.push(await im("./K.mjs"));',
  // no earlier load
  'import(K), require(ns) at once':
    'const a = im("./K.mjs"); got.push(rq("./ns.mjs")); got.push(await a);',
  'side, then import(ABC), require(K) at once':
    'await im("./side.mjs"); const a = im("./ABC.mjs"); got.push(rq("./K.mjs")); got.push(await a);',
};

const node = await import(
  pathToFileURL(resolve(tree, 'tools/node-parity-runner/src/run-in-node.ts')).href
);
const rifty = await import(
  pathToFileURL(resolve(tree, 'tools/node-parity-runner/src/run-in-rifty.ts')).href
);
for (const [name, body] of Object.entries(ROWS)) {
  const c = {
    kind: 'esm',
    setup: { files: FILES },
    code: `${head}${body}\nconsole.log(got.join(' ; '));`,
  };
  const [n1, n2, r] = [await node.runInNode(c), await node.runInNode(c), await rifty.runInRifty(c)];
  console.log(
    `${name} | Node ${String(n1).trim()}${n1 === n2 ? '' : ` / again ${String(n2).trim()}`} | rifty ${String(r).trim()}`,
  );
}
process.exit(0);
