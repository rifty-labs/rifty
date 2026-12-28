import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

const PROGRAM = String.raw`
const vm = require('node:vm');
const util = require('node:util');
const { Module: M, SourceTextModule: S, SyntheticModule: Y } = vm;
const say = (value) => typeof value === 'string' ? value : util.inspect(value, { depth: 4, breakLength: Infinity });
const row = async (name, run) => {
  try { console.log(name, '=>', say(await run())); }
  catch (e) { console.log(name, 'throws', e?.name, e?.code, e?.message); }
};
const context = vm.createContext({ out: [] });
const make = (code, options) => new S(code, { context, ...options });
const ready = (code, options, modules = []) => {
  const m = make(code, options);
  m.linkRequests(modules);
  m.instantiate();
  return m;
};
const run = async (code, options, modules) => {
  const m = ready(code, options, modules);
  await m.evaluate();
  return m.namespace;
};
const printed = async (code, options, modules) => {
  await run(code, options, modules);
  return context.out.splice(0);
};
const sources = (files) => {
  const made = {};
  const link = (name) => (made[name] ??= make(files[name], { identifier: name }));
  return link;
};
const graph = async (files) => {
  const link = sources(files);
  const m = link('main');
  await m.link(link);
  await m.evaluate();
  return context.out.splice(0);
};
(async () => {
  console.log(Object.keys(vm).filter((name) => /Module/.test(name)), util.inspect(Object.getOwnPropertyDescriptor(vm, 'SourceTextModule')));
  for (const C of [M, S, Y]) console.log(C.name, C.length, Object.getOwnPropertyNames(C.prototype));
  // What the constructors refuse.
  await row('Module', () => new M('x'));
  await row('source', () => new S(1));
  for (const options of [null, 1, { context: {} }, { context: null }, { identifier: 1 }, { lineOffset: '1' },
    { columnOffset: 1.5 }, { importModuleDynamically: 1 }, { initializeImportMeta: 1 },
    { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER },
    { cachedData: 'x' }, { cachedData: Buffer.from('x') }, { cachedData: new Uint8Array() }, { cachedData: undefined }])
    await row('options ' + util.inspect(options, { depth: 0 }), () => new S('1', options).status);
  await row('syntax before cachedData', () => make('let a a', { cachedData: Buffer.from('x') }));
  await row('exportNames', () => new Y('a', () => {}));
  await row('an exportNames twice', () => new Y(['a', 'b', 'a'], () => {}));
  await row('evaluateCallback', () => new Y(['a']));
  const other = vm.createContext({});
  await row('identifier', () => [new S('').identifier, new Y([], () => {}).identifier, new S('', { context: other }).identifier, new S('', { context: other }).identifier, make('', { identifier: '' }).identifier]);
  for (const code of ['let a a', 'export let a; export { a }', 'export { zz }', 'return 1', 'with (a) {}', '<!-- x', 'import { a a } from "b"', 'await = 1', 'const x', '}'])
    await row(code, () => make(code));
  await row('hashbang', () => printed('#!/bin/node\nout.push(1)'));
  // Requests.
  await row('moduleRequests', () => {
    const m = make('import "b"; import a from "a" with { type: "json" }; export * from "c"; export { x } from "b"');
    const [first] = m.moduleRequests;
    return [m.moduleRequests.map((r) => ({ ...r, attributes: { ...r.attributes } })), m.dependencySpecifiers, Object.isFrozen(m.moduleRequests), Object.isFrozen(first), m.moduleRequests === m.moduleRequests];
  });
  await row('attributes in another order', () => make('import "x" with { b: "1", a: "2" }; import "x" with { a: "2", b: "1" }').moduleRequests.map((r) => [r.specifier, Object.keys(r.attributes)]));
  // link.
  await row('status', async () => {
    const m = make('export let a = 1; export const f = () => a++; a');
    const seen = [m.status];
    const linked = m.link(() => {});
    seen.push(m.status);
    seen.push(await linked, m.status);
    try { m.namespace.a; } catch (e) { seen.push(e.name + e.message); }
    const done = m.evaluate();
    seen.push(m.status, await done, m.status, m.namespace.a, m.namespace.f(), m.namespace.a);
    return seen;
  });
  await row('evaluate unlinked', () => make('1').evaluate());
  await row('namespace unlinked', () => make('1').namespace);
  await row('error', () => make('1').error);
  await row('link twice', async () => { const m = make('1'); await m.link(() => {}); await m.link(() => {}); });
  await row('link evaluated', async () => { const m = ready('1'); await m.evaluate(); await m.link(() => {}); });
  await row('no linker', () => make('1').link(1));
  await row('no module', () => make('import "x"').link(() => 1));
  await row('another context', () => make('import "x"').link(() => new S('1')));
  await row('an errored module', async () => { const e = ready('throw 5'); await e.evaluate().catch(() => {}); await make('import "x"').link(() => e); });
  await row('after a failed link', async () => {
    const m = make('import "x"');
    await m.link(() => 1).catch(() => {});
    console.log(m.status, m.error.code);
    await m.link(() => {});
  });
  await row('a linker that throws', async () => {
    const m = make('import "x"');
    await m.link(() => { throw new RangeError('linker'); }).catch((e) => console.log(e.message));
    return m.status;
  });
  await row('linker arguments', async () => {
    const m = make('import a from "x" with { type: "json" }');
    let seen;
    await m.link((specifier, referrer, extra) => {
      seen = [specifier, referrer === m, { ...extra.attributes }, extra.assert === extra.attributes];
      return new Y(['default'], () => {}, { context });
    });
    return seen;
  });
  // linkRequests and instantiate.
  await row('sync', () => {
    const b = make('export const b = 1');
    const m = make('import { b } from "b"; export const a = b + 1');
    m.linkRequests([b]);
    const seen = [m.status];
    m.instantiate();
    seen.push(m.status, b.status, m.hasTopLevelAwait(), m.hasAsyncGraph());
    m.evaluate();
    return [...seen, m.status, b.status, m.namespace.a];
  });
  await row('count', () => make('import "a"').linkRequests([]));
  await row('no array', () => make('import "a"').linkRequests(1));
  await row('no module in it', () => make('import "a"').linkRequests([1]));
  await row('not linked', () => make('1').instantiate());
  await row('an import not linked', () => { const m = make('import "a"'); m.linkRequests([make('import "z"', { identifier: 'a' })]); m.instantiate(); });
  await row('instantiate twice', () => ready('1').instantiate());
  await row('linkRequests linked', () => ready('1').linkRequests([]));
  await row('hasAsyncGraph unlinked', () => make('1').hasAsyncGraph());
  await row('hasTopLevelAwait unlinked', () => make('await 1').hasTopLevelAwait());
  await row('hasAsyncGraph', () => ready('import "a"', {}, [ready('await 1')]).hasAsyncGraph());
  // Evaluation.
  await row('options', async () => { for (const o of [1, { timeout: 0 }, { timeout: '1' }, { breakOnSigint: 1 }]) await ready('1').evaluate(o).catch((e) => console.log(e.code, e.message)); });
  await row('a throw', async () => {
    const m = ready('throw new TypeError("B")');
    const [a, b] = [m.evaluate(), m.evaluate()];
    const seen = [m.status, a === b, m.error.message, typeof m.namespace];
    await a.catch(() => {});
    await b;
    return seen;
  });
  await row('a throw of an import', async () => {
    const child = make('throw "C"');
    const m = make('import "a"; out.push("never")');
    m.linkRequests([child]);
    m.instantiate();
    m.evaluate().catch(() => {});
    return [m.status, child.status, m.error, child.error, context.out.splice(0)];
  });
  await row('top-level await', async () => {
    const m = ready('export let a = await 7; out.push(await new Promise((r) => r(8)))');
    const done = m.evaluate();
    const seen = [m.status];
    await done;
    return [...seen, m.status, m.namespace.a, m.hasAsyncGraph(), context.out.splice(0)];
  });
  await row('a late throw', async () => {
    const m = ready('await 1; throw 9');
    const done = m.evaluate();
    const seen = [m.status];
    await done.catch((e) => seen.push(e));
    return [...seen, m.status, m.error];
  });
  await row('order', async () => {
    const m = ready('out.push("a"); await 1; out.push("b")');
    const done = m.evaluate();
    context.out.push('c');
    await done;
    return context.out.splice(0);
  });
  await row('evaluate twice', async () => { const m = ready('out.push(1)'); await m.evaluate(); await m.evaluate(); return context.out.splice(0); });
  // The graph.
  await row('live', () => graph({ main: 'import { n, up } from "a"; import * as ns from "a"; out.push(n); up(); out.push(n, ns.n)', a: 'export let n = 0; export const up = () => { n++ }' }));
  await row('cycle', () => graph({ main: 'import { b } from "b"; export function f() { return "F" } out.push("a" + b)', b: 'import { f } from "main"; out.push(f()); export const b = "B"' }));
  await row('cycle in TDZ', () => graph({ main: 'import { b } from "b"; export const a = 1', b: 'import { a } from "main"; export const b = a' }));
  await row('cycle that throws', async () => {
    const link = sources({ main: 'import "b"; throw 1', b: 'import "main"' });
    const m = link('main');
    await m.link(link);
    await m.evaluate().catch(() => {});
    return [m.status, link('b').status, link('b').error];
  });
  await row('status inside', async () => {
    const link = sources({ main: 'import "b"; look()', b: 'import "main"; look()' });
    context.look = () => context.out.push([link('main').status, link('b').status]);
    await link('main').link(link);
    await link('main').evaluate();
    return context.out.splice(0);
  });
  await row('stars', () => graph({ main: 'import * as ns from "s"; out.push(Object.keys(ns), ns.q, "q" in ns)', s: 'export * from "a"; export * from "b"; export * as c from "a"; export { x as y } from "a"; export default 0', a: 'export let q = 1, x = 2', b: 'export let q = 1, z = 3; export default 1' }));
  await row('order of a graph', () => graph({ main: 'import "a"; import "b"; out.push("main")', a: 'import "c"; await 0; out.push("a")', b: 'import "c"; out.push("b")', c: 'out.push("c")' }));
  await row('defaults', async () => { const ns = await run('export default class {}'); const f = await run('export default function () {}'); const g = await run('export default (() => {})'); return [ns.default.name, f.default.name, g.default.name]; });
  await row('missing', () => graph({ main: 'import { q } from "a"', a: '' }));
  await row('missing re-export', () => graph({ main: 'export { q } from "a"', a: '' }));
  await row('ambiguous', () => graph({ main: 'import { q } from "a"', a: 'export * from "b"; export * from "c"', b: 'export let q', c: 'export let q' }));
  await row('status after a missing name', async () => { const link = sources({ main: 'import { q } from "a"', a: '' }); await link('main').link(link).catch(() => {}); return link('main').status; });
  await row('a name of a built module', () => { const m = make('import d from "a"'); m.linkRequests([new Y(['a'], () => {}, { context })]); m.instantiate(); });
  await row('a sealed namespace', async () => {
    const a = ready('export let v = 1; export const f = () => 1');
    await a.evaluate();
    const y = new Y(['z'], () => {}, { context });
    const code = 'import * as ns from "a"; import * as y from "y"; for (const t of [() => { ns.extra = 1 }, () => { delete ns.v }, () => { y.extra = 1 }]) try { t(); out.push("done") } catch (e) { out.push(e.message) } for (const n of [ns, y]) out.push(Object.isSealed(n), Reflect.set(n, "extra", 1), Reflect.deleteProperty(n, "f"), Reflect.defineProperty(n, "v", { get: () => 2 })); try { ns.f = 1; out.push("done") } catch (e) { out.push(e.name) } export * from "a"';
    return [await printed(code, {}, [a, y]), Object.keys(a.namespace), a.namespace.v];
  });
  // Code of a module.
  await row('strict', () => printed('out.push(typeof this, (function () { return typeof this })()); try { und = 1 } catch (e) { out.push(e.name, e.message) }'));
  await row('own names', async () => { const c = vm.createContext({}); const m = new S('var a = 1; function f() {} let l; class K {}', { context: c }); await m.link(() => {}); await m.evaluate(); return Object.keys(c); });
  await row('globals', () => printed('out.push(typeof out, typeof require, globalThis.out === out, typeof globalThis.nope)'));
  await row('eval', () => printed('let x = 1; eval("var y = 2"); out.push(typeof y, eval("x"), (0, eval)("this") === globalThis, new Function("return this")() === globalThis)'));
  await row('async context', () => printed('for await (const v of (async function* () { yield* [1, 2] })()) out.push(v); await using d = { async [Symbol.asyncDispose]() { out.push("d") } }; out.push(await Promise.resolve(3))'));
  await row('no context', async () => { const m = new S('export const a = [], g = globalThis, t = typeof this'); await m.link(() => {}); await m.evaluate(); return [m.namespace.a instanceof Array, m.namespace.g === globalThis, m.namespace.t, m.context]; });
  // Where it is.
  await row('stack', async () => {
    const m = ready('\n\n  const f = () => { throw new Error("Z") }; f()', { identifier: 'file:///q/s.mjs', lineOffset: 3 });
    try { await m.evaluate(); } catch (e) { return e.stack.split('\n').slice(0, 3); }
  });
  await row('stack on the first line', async () => {
    try { await run('import { a } from "a"; a; undefinedName()', { identifier: 'first.mjs' }, [ready('export const a = 1')]); } catch (e) { return e.stack.split('\n').slice(0, 2); }
  });
  await row('stack behind an await', async () => {
    try { await run('await 1; const a = await 2; a.b.c', { identifier: 'tla.mjs' }); } catch (e) { return e.stack.split('\n').slice(0, 2); }
  });
  // import.meta and import().
  await row('import.meta', async () => {
    const seen = await printed('out.push(import.meta.u, Object.getPrototypeOf(import.meta), import.meta === import.meta)', { initializeImportMeta(meta, module) { meta.u = module.identifier; }, identifier: 'M' });
    return seen;
  });
  await row('import.meta before its module', async () => {
    const files = { main: 'import "b"; export function url() { return import.meta.u }', b: 'import { url } from "main"; out.push(url())' };
    const made = {};
    const link = (name) => (made[name] ??= make(files[name], { identifier: name, initializeImportMeta(meta, m) { meta.u = m.identifier; } }));
    await link('main').link(link);
    await link('main').evaluate();
    return context.out.splice(0);
  });
  await row('import.meta of none', () => printed('out.push(Reflect.ownKeys(import.meta).length)'));
  await row('no import.meta', async () => { let n = 0; await run('1', { initializeImportMeta() { n++; } }); return n; });
  await row('import() of none', () => run('await import("a")'));
  await row('import() of no module', () => run('await import("a")', { importModuleDynamically: () => 1 }));
  await row('import()', async () => {
    const seen = [];
    let m;
    const importModuleDynamically = async (specifier, referrer, attributes, phase) => {
      seen.push(specifier, referrer === m, { ...attributes }, phase);
      return ready('export const a = 5').evaluate().then(() => run('export const a = 5'));
    };
    m = ready('out.push((await import("q", { with: { type: "json" } })).a)', { importModuleDynamically });
    await m.evaluate();
    return [...seen, context.out.splice(0)];
  });
  await row('import() of a module', async () => {
    const d = ready('export const a = 6');
    await d.evaluate();
    return printed('out.push((await import("q")).a)', { importModuleDynamically: () => d });
  });
  await row('import() of an unlinked one', () => run('await import("q")', { importModuleDynamically: () => make('1') }));
  await row('import() of a failed one', async () => { const d = ready('throw 7'); await d.evaluate().catch(() => {}); return run('try { await import("q") } catch (e) { out.push(e) }', { importModuleDynamically: () => d }).then(() => context.out.splice(0)); });
  await row('import() of a script', async () => {
    const d = new Y(['z'], function () { this.setExport('z', 9); }, { context });
    await d.evaluate();
    const f = vm.compileFunction('return import("k")', [], { parsingContext: context, importModuleDynamically: () => d });
    return (await f()).z;
  });
  await row('a function of the same text', async () => {
    const options = { filename: 'same', parsingContext: context };
    vm.compileFunction('out.push(typeof module)', ['module'], options)(1);
    await run('out.push(typeof module)', { identifier: 'same' });
    vm.compileFunction('out.push(typeof module)', ['module'], options)(1);
    return context.out.splice(0);
  });
  // SyntheticModule.
  await row('synthetic', async () => {
    const m = new Y(['b', 'a'], function () { this.setExport('a', 1); }, { context, identifier: 's' });
    const seen = [m.status, m.link(), Object.keys(m.namespace), m.namespace.a];
    m.setExport('b', 0);
    const done = m.evaluate();
    seen.push(m.status);
    await done;
    m.setExport('b', 3);
    return [...seen, m.namespace.a, m.namespace.b, m.identifier];
  });
  await row('synthetic, a name it lacks', () => new Y(['a'], () => {}).setExport('z', 1));
  await row('synthetic, no name', () => new Y(['a'], () => {}).setExport(1, 1));
  await row('synthetic, a throw', async () => {
    const y = new Y(['a'], () => { throw new Error('S'); }, { context });
    const m = ready('import "a"', {}, [y]);
    m.evaluate().catch(() => {});
    return [m.status, y.status, y.error.message, m.error === y.error];
  });
  await row('synthetic, an async callback', async () => {
    const y = new Y(['a'], async function () { await 1; this.setExport('a', 2); }, { context });
    const done = y.evaluate();
    const seen = [y.status, y.namespace.a];
    await done;
    await 1;
    return [...seen, y.namespace.a];
  });
  await row('synthetic, live', async () => {
    const y = new Y(['default', 'n'], () => {}, { context });
    const m = ready('import d, { n } from "y"; export const read = () => [d, n]', {}, [y]);
    await m.evaluate();
    y.setExport('default', 1);
    y.setExport('n', 2);
    return m.namespace.read().join();
  });
  // Over a part linked before: its names, stars, ambiguous and missing ones.
  await row('linked before', async () => {
    const a = ready('export let n = 1; export const both = "a"; export const add = () => ++n; export default 5');
    const b = ready('export const both = "b"; export const own = 2');
    const mid = ready('export * from "a"; export * from "b"; export const top = 3', {}, [a, b]);
    await mid.evaluate();
    const m = ready('import { add, n } from "mid"; add(); out.push(n); export * from "mid"; export * as mid from "mid"', {}, [mid, mid]);
    await m.evaluate();
    return [context.out.splice(0), Object.keys(m.namespace), Object.keys(m.namespace.mid), m.namespace.n, 'both' in m.namespace, m.hasAsyncGraph()];
  });
  for (const name of ['both', 'zz', 'default as d'])
    await row(name + ' of a part linked before', async () => {
      const [a, b] = [ready('export const both = 1; export default 1'), ready('export const both = 2')];
      const mid = ready('export * from "a"; export * from "b"', {}, [a, b]);
      return ready('import { ' + name + ' } from "mid"', { identifier: 'main' }, [mid]).status;
    });
  await row('hasAsyncGraph over a part linked before', async () => {
    const a = ready('await 1');
    const b = ready('import "a"', {}, [a]);
    return [b.hasAsyncGraph(), ready('import "b"', {}, [b]).hasAsyncGraph(), ready('import "c"', {}, [ready('')]).hasAsyncGraph()];
  });
  await row('inspect', () => util.inspect(new S('1', { context: vm.createContext({ a: 1 }), identifier: 'i' })));
  await row('this', () => Object.getOwnPropertyDescriptor(M.prototype, 'status').get.call({}));
  await row('cached data of an evaluated one', async () => { const m = ready('1'); await m.evaluate(); m.createCachedData(); });
})();
`;

/** `vm.SourceTextModule` and `vm.SyntheticModule`: there with `--experimental-vm-modules` only. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 4,
  cwd: '/project',
  setup: {
    files: {
      'project/main.cjs': PROGRAM,
      'project/none.cjs':
        "console.log(Object.keys(require('vm')).filter((name) => /Module/.test(name)))",
      'project/names.mjs':
        "import { SourceTextModule, SyntheticModule, Module } from 'node:vm'; console.log(SourceTextModule.name, SyntheticModule.name, Module.name)",
    },
  },
  code: `${RUN_NODE}
(async () => {
  await run(['none.cjs']);
  await run(['--experimental-vm-modules', 'main.cjs']);
  await run(['names.mjs'], { env: { NODE_OPTIONS: '--experimental-vm-modules' } });
  await run(['--experimental-vm-modules', '--no-warnings', '-e', 'new (require("vm").SourceTextModule)("")']);
})();
`,
} satisfies ParityCase;
