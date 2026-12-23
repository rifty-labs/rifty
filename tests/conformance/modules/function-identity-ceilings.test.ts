import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { installRealmFunction } from '@riftydev/runtime-js/internal';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { beforeAll, describe, expect, it } from 'vitest';

// ADR-0630: every module sees one `Function`; only a `Function` called or
// constructed in place (`ROUTED_FORMS`, parity modules/function-import-base-across-modules)
// carries its module's import() base. Declared gaps pinned against live Node (the oracle runs
// the same files): a fix turns a row red. Equal rows: parity modules/function-identity-across-*,
// modules/function-import-base-across-modules.

const imp = (tag: string): string => `"return import('./x.mjs').then((m) => m.default) // ${tag}"`;

const I = '"return import(\'./x.mjs\').then((m) => m.default)"';
// How a module, or a function it built, reaches a constructor without naming it at the call: the
// forms the retired load-time guard refused. Each is evaluated in a CommonJS module, an ES module
// and the body of a `new Function` in each.
const REACHED: readonly string[] = [
  `(() => {}).constructor(${I})`,
  `(() => {})?.constructor(${I})`,
  `(async () => {}).constructor(${I})`,
  `(() => {})['con'.concat('structor')](${I})`,
  `(0, (() => {}).constructor)(${I})`,
  `(() => {}).constructor("return " + "im" + "port('./x.mjs').then((m) => m.default)")`,
  `(() => { const F = (() => {}).constructor; return F(${I}); })()`,
  `(() => { const { constructor: F } = () => {}; return F(${I}); })()`,
  `(() => { const [F] = [(() => {}).constructor]; return F(${I}); })()`,
  `(() => { const { F = Function } = {}; return F(${I}); })()`,
  `(() => { const { F = Function.prototype.constructor } = {}; return F(${I}); })()`,
  `(() => { const F = Function; return F(${JSON.stringify(String.raw`return eval("\x69mport('./x.mjs')").then((m) => m.default)`)}); })()`,
  `Reflect.get(Function.prototype, 'constructor')(${I})`,
  `Reflect.get(globalThis, 'Function')(${I})`,
  `(() => { const get = Reflect.get; return get(globalThis, 'Function')(${I}); })()`,
  `globalThis['Fun'.concat('ction')](${I})`,
  `Reflect.apply((() => {}).constructor, undefined, [${I}])`,
  `Reflect.construct((() => {}).constructor, [${I}])`,
  `(() => { const R = Reflect; return R.construct(Function, [${I}]); })()`,
  `(() => { const apply = Reflect.apply; return apply(Function, undefined, [${I}]); })()`,
  `(() => { const { construct } = Reflect; return construct(Function, [${I}]); })()`,
  `Object.getOwnPropertyDescriptor(Function.prototype, 'constructor').value(${I})`,
  `(() => { const O = Object; const { value: F } = O.getOwnPropertyDescriptor(Function.prototype, 'constructor'); return F(${I}); })()`,
  `(() => { const get = Reflect.getOwnPropertyDescriptor; return get(Function.prototype, 'constructor').value(${I}); })()`,
  `Object.getOwnPropertyDescriptors(Function.prototype).constructor.value(${I})`,
  `(() => { const all = Object.getOwnPropertyDescriptors(Function.prototype); const F = all.constructor.value; return F(${I}); })()`,
  `Object.values(Object.getOwnPropertyDescriptors(Function.prototype)).find((d) => d.value && d.value.name === 'Function').value(${I})`,
];
// Written in place, but in a built function's text, where rifty renames nothing.
const NESTED: readonly string[] = [
  `Function(${I})`,
  `Function("return " + "im" + "port('./x.mjs').then((m) => m.default)")`,
  `Function.call(undefined, ${I})`,
  `Function.apply(undefined, [${I}])`,
  `Function.bind(undefined, ${I})()`,
  `Reflect.construct(Function, [${I}])`,
  `Reflect.apply(Function, undefined, [${I}])`,
  `Function('return Reflect.apply(Function, undefined, [' + ${JSON.stringify(I)} + '])')()`,
];
const built = (form: string): string => `new Function(${JSON.stringify(`return ${form}`)})()`;
const reachedRows = [...REACHED, ...REACHED.map(built), ...NESTED.map(built)];
const reachedTable = `[${reachedRows.map((form) => `() => ${form}`).join(',\n')}]`;

const FILES: Record<string, string> = {
  'reached.cjs': `module.exports = ${reachedTable};\n`,
  'reached.mjs': `export default ${reachedTable};\n`,

  'x.mjs': "export default 'main-dir';\n",
  'a/x.mjs': "export default 'a-dir';\n",
  'a/mod.cjs': `
    exports.F = Function;
    exports.buildWith = (C, src) => new C(src);
    exports.alias = () => { const F = Function; return new F(${imp('a-alias')}); };
    exports.sequence = () => (0, Function)(${imp('a-sequence')});
    exports.made = function () {};
    exports.bound = Function.bind(null);
    exports.Callable = class extends Function { constructor(s) { super(s); } };
    exports.storedBind = () => { const B = Function.bind(null); return B(${imp('a-stored-bind')}); };
    exports.reflectAlias = () => { const { apply } = Reflect; return apply(Function, null, [${imp('a-reflect-alias')}]); };
    exports.computedMember = () => Function['call'](null, ${imp('a-computed')});
    exports.composition = () => Function.call.call(Function, null, ${imp('a-composition')});
  `,
  'a/mod.mjs': 'export const F = Function;\n',
  'a/eval.mjs': `
    const body = ${imp('am-eval')};
    export const viaEval = () => eval('new Function(' + JSON.stringify(body) + ')');
  `,
  'main.cjs': `
    let n = 0;
    const src = () => "return import('./x.mjs').then((m) => m.default) // " + n++;
    const row = (k, f) => Promise.resolve().then(f).then(
      (v) => [k, v],
      (e) => [k, 'ERR ' + (e && (e.feature || e.code || e.name))],
    );
    exports.run = async () => {
      const a = require('./a/mod.cjs');
      const m = await import('./a/mod.mjs');
      const reached = { cjs: require('./reached.cjs'), esm: (await import('./reached.mjs')).default };
      return Promise.all([
        row('passedHere', () => new a.F(src())()),
        row('ownPassedToA', () => a.buildWith(Function, src())()),
        row('aliasInA', () => a.alias()()),
        row('sequenceInA', () => a.sequence()()),
        row('esmPassedHere', () => new m.F(src())()),
        row('boundInA', () => a.bound(src())()),
        row('subclassInA', () => new a.Callable(src())()),
        row('esmDirectEvalInA', () => import('./a/eval.mjs').then((e) => e.viaEval()())),
        row('storedBindInA', () => a.storedBind()()),
        row('reflectAliasInA', () => a.reflectAlias()()),
        row('computedMemberInA', () => a.computedMember()()),
        row('compositionInA', () => a.composition()()),
        ...['cjs', 'esm'].flatMap((kind) =>
          reached[kind].map((form, i) => row(kind + ' ' + i, () => form()())),
        ),
      ]);
    };
  `,
};

const RUN = "require('./main.cjs').run().then((r) => console.log(JSON.stringify(r)))";

function inNode(): unknown {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-function-identity-')));
  try {
    for (const [rel, text] of Object.entries(FILES)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
    const r = spawnSync(process.execPath, ['-e', RUN], { cwd: dir, encoding: 'utf8' });
    expect(r.stderr).toBe('');
    return JSON.parse(r.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function inRifty(): Promise<unknown> {
  const vfs = new MemoryFsSync();
  vfs.loadFixture(Object.fromEntries(Object.entries(FILES).map(([k, v]) => [`/w/${k}`, v])));
  const loader = createModuleLoader(vfs);
  const main = loader.require('/w/main.cjs', '/w/entry.cjs') as { run(): Promise<unknown> };
  return main.run();
}

const PASSED = 'ERR module-loader.function-constructor-passed';

describe('import() base of a Function reached by value: declared gap vs live Node', () => {
  // As the realms rifty runs guests in; this file's worker is its own.
  beforeAll(() => installRealmFunction());

  it('import() through passed/aliased/derived constructors rejects by name where Node resolves', async () => {
    const node = Object.fromEntries(inNode() as [string, unknown][]);
    const rifty = Object.fromEntries((await inRifty()) as [string, unknown][]);
    // Node: the base is the module whose code calls the constructor.
    const reached = (value: string) =>
      Object.fromEntries(
        ['cjs', 'esm'].flatMap((kind) => reachedRows.map((_, i) => [`${kind} ${i}`, value])),
      );
    expect(node).toEqual({
      passedHere: 'main-dir',
      ownPassedToA: 'a-dir',
      aliasInA: 'a-dir',
      sequenceInA: 'a-dir',
      esmPassedHere: 'main-dir',
      boundInA: 'main-dir',
      subclassInA: 'a-dir',
      esmDirectEvalInA: 'a-dir',
      storedBindInA: 'a-dir',
      reflectAliasInA: 'a-dir',
      computedMemberInA: 'a-dir',
      compositionInA: 'a-dir',
      ...reached('main-dir'),
    });
    // backlog runtime-js/function-constructor-passed-import-base.
    expect(rifty).toEqual(Object.fromEntries(Object.keys(node).map((key) => [key, PASSED])));
  });
});
