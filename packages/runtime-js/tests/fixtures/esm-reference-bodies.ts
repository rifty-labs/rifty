/** Import-reference rewrite sites (`esm-transform-golden.test.ts`, `esm-plan-record.test.ts`). */
export const REFERENCE_IMPORTS = `import x, { y, 'z w' as z, __proto__ } from './a.mjs';\nimport * as n from './b.mjs';\n`;

/** One body per import-reference rewrite site: reads, every write form, shorthands, calls, meta. */
export const REFERENCE_BODIES = [
  'x; y; z; n; x.p; n.y; x[y]; `${x}`; x?.p; typeof x;',
  'a = x\nx\n(y)\n[z]',
  "x = 1; x += 1; x++; --y; x &&= 1; x ||= 1; x ??= 1; n = 1; n++; n += '';",
  '[x, ...y] = []; ({ x, y = 1, k: z, ...n } = {}); [x = y] = []; ({ x = () => x } = {});',
  'for (x of []); for (y in {}); for ([x] of []); for ({ y } of []);',
  '({ x, y, __proto__ }); ({ [x]: y, x() {}, get y() { return z; } });',
  'x(); x`t`; x?.(); new x(); (x)(); n.y(); y?.p(); eval(x); eval(`${y}`);',
  'import.meta.url; import(x); import(`./${y}.mjs`);',
  'class C extends x { [y] = z; static { x; } m(a = x) { return y; } }',
  'export default x++;',
  'export default (0, x = class {});',
  'export const f = () => x++\nexport function g() { return y = z; }\nexport class K { s = x; }',
  'export { x, y as yy, n };\nexport * from "./c.mjs";\nexport { q } from "./d.mjs";\nx;',
  'await x; for await (const a of [x]) y += await 0; await (x = y);',
  'function f(a = x, { b = y } = z) { var x; return a + b; } let w = () => ({ x } = {});',
  'switch (x) { case y: z++; } try { x = 1; } catch ({ y = x }) { z = y; }',
];
