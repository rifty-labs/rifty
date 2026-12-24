import type { ParityCase } from '../../src/types.ts';

// ADR-0641: a module loads whatever it says about the global `Function`; what it does with it is
// decided when the code runs. Every form the retired load-time guard refused, each in a CommonJS
// and an ES module of its own: reads give the one `Function`, writes replace it as in Node (the
// `finally` restores it). `k` is `'Function'` at run time only.

const READS: readonly string[] = [
  'globalThis.Function === Function',
  'global.Function === Function',
  'globalThis[k] === Function',
  'globalThis["Fun" + "ction"] === Function',
  'globalThis["Fun" + k.slice(3)]("return 1")()',
  'globalThis[{ toString: () => k }]("return 2")()',
  '(() => { const g = globalThis; return g.Function === Function; })()',
  '(() => { const { Function: F } = globalThis; return F === Function; })()',
  '(() => { const { [k]: C } = globalThis; return new C("return 3")(); })()',
  '(() => { const C = globalThis[k]; return new C("return 4")(); })()',
  'Reflect.get(globalThis, "Function")("return 5")()',
  'Reflect.get(globalThis, k)("return 6")()',
  '(() => { const get = Reflect.get; return get(globalThis, k)("return 7")(); })()',
  'new globalThis.Function("a", "return a + 1")(7)',
  'new globalThis["Fun" + "ction"]("return 9")()',
  'new globalThis[k]("return 10")()',
  'globalThis[k]("return 11")()',
  'globalThis[k]?.("return 12")()',
  'globalThis?.[k]("return 13")()',
  'globalThis[k].call(null, "return 14")()',
  'globalThis[k].apply(null, ["return 15"])()',
  'globalThis[k].bind(null, "return 16")()()',
  'globalThis[Symbol.for("not there")]?.()',
  '(() => { eval(k); return new globalThis[k]("return 17")(); })()',
  '(() => { eval("eval(\'1\')"); return new globalThis[k]("return 18")(); })()',
  '(() => { eval?.(k); (0, eval)(k); eval(...[k]); return globalThis[k]("return 19")(); })()',
  '(function () {}) instanceof globalThis.Function',
  '(function () {}).constructor === Function',
  'Function.prototype.constructor === Function',
  'Object.getPrototypeOf(Object.getPrototypeOf(async () => {}).constructor) === Function',
  'new Function("return Function")() === Function',
  '(0, eval)("Function") === Function',
  'eval("Function") === Function',
  'globalThis.eval("Function") === Function',
  '(() => { const e = eval; return e("Function") === Function; })()',
  'eval("var Function = 1; Function")',
  '(() => { eval("var Function = () => \'eval-local\'"); return Function(); })()',
  '(() => {}).constructor("return 20")()',
  'new (Object.getPrototypeOf(async function () {}).constructor)("return 21")().constructor === Promise',
  '[...new (Object.getPrototypeOf(function* () {}).constructor)("yield 22")()].join()',
  'Object.getOwnPropertyDescriptor(Function.prototype, "constructor").value("return 23")()',
  'JSON.stringify(Object.getOwnPropertyDescriptor(globalThis, "Function"))',
  'JSON.stringify(Object.getOwnPropertyDescriptor(Function.prototype, "constructor"))',
  'JSON.stringify(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(async () => {}), "constructor"))',
  '[Function.name, Function.length, typeof Function, Function instanceof Function].join()',
  'Object.prototype.toString.call(Function) + Object.getOwnPropertyNames(Function).sort()',
  '[Function, async () => {}, function* () {}, async function* () {}].map((f) => f === Function ? String(f) : [f.constructor, f.constructor.name, f.constructor.length].map(String)).join()',
  '[Function, async () => {}, function* () {}, async function* () {}].map((f, i) => String((i ? f.constructor : f)("a", "b", "return a // import()"))).join()',
  '(() => { const f = new Function("s", "return import(s)"); return [f.name, f.length, f instanceof Function, f.constructor === Function, String(f)].join(); })()',
  '(() => { class F extends Function {} return new F("return 24")() + String(new F() instanceof F); })()',
  '(() => { class F extends Function { constructor(s) { super(s); } } return [new F("return import(1)"), new F("return 1")].map((f) => f instanceof F && f.constructor === F).join(); })()',
  '(() => { class O {} return ["return 1", "return import(1)"].map((s) => Reflect.construct(Function, [s], O) instanceof O).join(); })()',
];

const WRITES: readonly string[] = [
  'Function = X',
  'globalThis.Function = X',
  'global.Function = X',
  'globalThis["Fun" + "ction"] = X',
  'globalThis[k] = X',
  'globalThis[{ toString: () => k }] = X',
  'globalThis[(0, k)] = X',
  'globalThis[globalThis.other = k] = X',
  'globalThis[globalThis[k] = "other"] = X',
  'for (const [name, value] of Object.entries({ other: 1, Function: X })) globalThis[name] = value',
  'globalThis[k] ??= X',
  'globalThis[k] ||= X',
  'globalThis[k] &&= X',
  'globalThis[k] += "x"',
  'globalThis[k]++',
  'globalThis[k]--',
  '++globalThis[k]',
  'for (globalThis[k] in { a: 1 });',
  'for (globalThis[k] of [X]);',
  '[globalThis.Function] = [X]',
  '[globalThis[k]] = [X]',
  '[globalThis[k] = X] = []',
  '({ x: Function } = { x: X })',
  '({ a: globalThis[k] } = { a: X })',
  '{ const g = globalThis; g.Function = X; }',
  '{ let g; ({ g } = { g: globalThis }); g.Function = X; }',
  '{ const { g = globalThis } = {}; g.Function = X; }',
  '{ const [g = globalThis] = []; g.Function = X; }',
  '((g = globalThis) => { g.Function = X; })()',
  'globalThis.Function = globalThis.Function',
  'Object.assign(globalThis, { Function: X })',
  'Object.assign(globalThis, make(X))',
  'Object.defineProperty(globalThis, "Function", { value: X, writable: true, configurable: true })',
  'Object.defineProperty(globalThis, k, { value: X, writable: true, configurable: true })',
  'Object.defineProperties(globalThis, { Function: { value: X, writable: true, configurable: true } })',
  'Object.defineProperties(globalThis, { [k]: { value: X, writable: true, configurable: true } })',
  'Reflect.set(globalThis, "Function", X)',
  'Reflect.set(globalThis, k, X)',
  'Reflect.defineProperty(globalThis, k, { value: X, writable: true, configurable: true })',
  'globalThis.__defineGetter__("Function", () => X)',
  'globalThis.__defineGetter__(k, () => X)',
  'globalThis.__defineSetter__(k, X)',
  'globalThis.Function = undefined; return (() => { try { return Function("return 1")(); } catch (e) { return e.name; } })()',
  'delete globalThis.Function',
  'delete globalThis?.Function',
  'delete globalThis[k]',
  'delete globalThis?.[k]',
  'delete (globalThis.Function = X)',
  'delete Object.defineProperty(globalThis, "Function", { value: X, configurable: true })',
  'Reflect.deleteProperty(globalThis, "Function")',
  'Reflect.deleteProperty(globalThis, k)',
  '(0, eval)("var Function = function Evaluated() { return () => 1; }")',
  'globalThis.eval("var Function = function Evaluated() { return () => 1; }")',
  'globalThis["eval"]("var Function = function Evaluated() { return () => 1; }")',
  '(0, globalThis.eval)("var Function = function Evaluated() { return () => 1; }")',
  '{ const e = globalThis["ev" + "al"]; e("globalThis.Function = function Evaluated() { return () => 1; }"); }',
  '{ const [e] = [eval]; e("globalThis.Function = function Evaluated() { return () => 1; }"); }',
  '{ const { x: e } = { x: eval }; e("globalThis.Function = function Evaluated() { return () => 1; }"); }',
  'eval("globalThis.Function = X")',
];

const CJS_READS: readonly string[] = [
  '(() => { with ({}) { return new global[k]("return 1")(); } })()',
  '(() => { with ({ Function: () => "with-local" }) { return Function(); } })()',
  '((eval) => { eval("var made = 1"); return new global[k]("return 2")() + made; })(globalThis.eval)',
  '((eval) => { eval("var Function = () => \'eval-local\'"); return Function(); })(globalThis.eval)',
  '(() => { { var eval = globalThis.eval; } eval(k); return new global[k]("return 3")(); })()',
  '(() => { let eval = globalThis.eval; eval(k); return new global[k]("return 4")(); })()',
  '(() => { try { throw globalThis.eval; } catch (eval) { eval(k); } return new global[k]("return 5")(); })()',
];

const body = `
  const real = Object.getOwnPropertyDescriptor(globalThis, 'Function');
  function X() { return () => 'replaced'; }
  const make = (value) => ({ Function: value, other: 1 });
  const seen = () => {
    if (!('Function' in globalThis)) try { return Function('return 1'); } catch (e) { return e.name + e.message; }
    const own = typeof Function === 'function' ? [Function.name, new Function('return 1')(), Function('return 1')(), Function.call(null, 'return 1')()] : [typeof Function];
    return own.join() + ' ' + typeof globalThis.Function;
  };
`;
const read = (form: string): string => `(k) => ${form}`;
const write = (form: string): string =>
  `(k) => { try { ${form}; return seen(); } finally { delete globalThis.other; Object.defineProperty(globalThis, 'Function', real); } }`;

const files: Record<string, string> = {};
const rows: string[] = [];
for (const [kind, forms, render] of [
  ['read', READS, read],
  ['write', WRITES, write],
  ['cjs-read', CJS_READS, read],
] as const) {
  const cjsOnly = kind === 'cjs-read';
  forms.forEach((form, i) => {
    files[`${kind}-${i}.cjs`] = `${body}exports.f = ${render(form)};\n`;
    if (!cjsOnly) files[`${kind}-${i}.mjs`] = `${body}export const f = ${render(form)};\n`;
    rows.push(JSON.stringify([`${kind}-${i}`, form, cjsOnly]));
  });
}

const c: ParityCase = {
  patchesSharedRealm: true,
  setup: { files },
  code: `
    (async () => {
      const show = async (label, load) => {
        try { console.log(label, String((await load()).f('Function'))); }
        catch (e) { console.log(label, 'ERR', e.name, e.message); }
      };
      for (const [file, form, cjsOnly] of [${rows.join(',\n')}]) {
        await show('cjs ' + form, async () => require('./' + file + '.cjs'));
        if (!cjsOnly) await show('esm ' + form, () => import('./' + file + '.mjs'));
      }
    })();
  `,
};

export default c;
