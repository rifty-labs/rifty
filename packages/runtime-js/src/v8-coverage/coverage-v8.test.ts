// Rifty's counters against the engine's own `Profiler.takePreciseCoverage`, one program run twice.
import fs from 'node:fs';
import { Session } from 'node:inspector';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { asyncContext } from '@riftydev/io/internal';
import { describe, expect, it } from 'vitest';
import { markOf } from '../module-loader/async-context-rewrite.ts';
import { applyEdits } from '../module-loader/esm-edits.ts';
import { type FunctionCoverage, collectCoverage } from './collect.ts';
import { planCoverage } from './ranges.ts';

/** The names the insertions read, on the realm's own cell. */
const cell = (own: object): void => {
  const realm = globalThis as Record<string, unknown>;
  for (const mark of ['ª', 'ªª', 'ªªª']) {
    if (!realm[mark])
      Object.defineProperty(realm, mark, { value: asyncContext, configurable: true });
    Object.assign(realm[mark] as object, own);
  }
};
type Run = (code: string, filename: string) => unknown;
const script: Run = (code, filename) => vm.runInThisContext(code, { filename });

async function engine(source: string, run: Run, drive: (made: never) => unknown) {
  const session = new Session();
  session.connect();
  session.post('Profiler.enable');
  session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  const url = `v8-${Math.random()}`;
  await drive(run(source, url) as never);
  let functions: FunctionCoverage[] = [];
  session.post('Profiler.takePreciseCoverage', (_, { result }) => {
    functions = result.find((entry) => entry.url === url)?.functions ?? [];
  });
  session.post('Profiler.stopPreciseCoverage');
  session.disconnect();
  return functions;
}

async function ours(source: string, run: Run, drive: (made: never) => unknown) {
  const { edits, functions, counters } = planCoverage(
    source,
    markOf(source),
    { ecmaVersion: 'latest', allowReturnOutsideFunction: true, allowHashBang: true },
    0,
  );
  const k = new Float64Array(counters);

  const j = class {
    ª: unknown;
    constructor(at: number, value: unknown) {
      (k[at] as number)++;
      this.ª = value;
    }
  };
  const l = class {
    ª: unknown;
    constructor(at: number, value: unknown) {
      if (value !== undefined && value !== null) (k[at] as number)++;
      this.ª = value;
    }
  };
  const v = class {
    ª: unknown;
    constructor(at: number, value: unknown) {
      if (value === undefined || value === null) (k[at] as number)--;
      this.ª = value;
    }
  };
  cell({ k, j, l, v, h: [] });
  const { body } = applyEdits(source, edits);
  await drive(run(body, 'ours') as never);
  return collectCoverage(functions, k, 0, new Set());
}

const place = ({ ranges }: FunctionCoverage) => `${ranges[0]?.startOffset}-${ranges[0]?.endOffset}`;
const shown = (source: string, covered?: FunctionCoverage) =>
  covered && {
    name: covered.functionName,
    block: covered.isBlockCoverage,
    ranges: covered.ranges.map(
      ({ startOffset, endOffset, count }) =>
        `${count}:${startOffset}-${endOffset}:${source.slice(startOffset, endOffset).slice(0, 60)}`,
    ),
  };

async function compare(source: string, drive: (made: never) => unknown = () => {}, run = script) {
  const theirs = await engine(source, run, drive);
  const mine = await ours(source, run, drive);
  const at = new Map(mine.map((covered) => [place(covered), covered]));
  let names = 0;
  const misnamed: unknown[] = [];
  const differ = theirs.filter((covered) => {
    const other = at.get(place(covered));
    if (other && other.functionName !== covered.functionName) {
      names++;
      if (names <= 12)
        misnamed.push([
          covered.functionName,
          other.functionName,
          source.slice(
            Math.max(0, (covered.ranges[0]?.startOffset ?? 0) - 60),
            (covered.ranges[0]?.startOffset ?? 0) + 30,
          ),
        ]);
    }
    return (
      !other ||
      JSON.stringify([other.isBlockCoverage, other.ranges]) !==
        JSON.stringify([covered.isBlockCoverage, covered.ranges])
    );
  });
  const known = new Set(theirs.map(place));
  return {
    functions: theirs.length,
    names,
    misnamed,
    differ: differ.map((covered) => ({
      v8: shown(source, covered),
      ours: shown(source, at.get(place(covered))),
    })),
    extra: mine
      .filter((covered) => !known.has(place(covered)))
      .map((covered) => shown(source, covered)),
  };
}

const run = (made: () => unknown) => made();
const SMALL: [string, string, ((made: never) => unknown)?][] = [
  [
    'if/else',
    '(() => { let n = 0; for (const x of [1, 5, 9]) { if (x > 7) n++; else if (x > 3) { n--; } else n = 0; } return n; })()',
  ],
  [
    'optional chain',
    '(() => { const o = { a: { b: 1, f() { return this; } } }; let u; o?.a?.b; u?.a.b; u?.[1]; o.a?.f?.()?.b; o.z?.(1); u?.a.b.c?.d; delete o?.a?.b; class P { #q = 1; static r(x) { return x?.#q; } } P.r(new P()); P.r(null); return o.a?.f() === o.a; })()',
  ],
  [
    'class members',
    "(() => { class A { x = 1; ['y' + 1] = () => 2; static z = 3; static { this.q = this.z > 2 ? 1 : 2; } #p = 4 || 5; m() {} w; } class C extends A { constructor() { super(); } } class D extends A {} new C(); return new D(); })()",
  ],
  [
    'jumps and loops',
    '(() => { let s = 0; a: for (let i = 0; i < 4; i++) { for (;;) { s++; if (s > 5) break a; if (s % 2) continue a; break; } } do { s--; } while (s > 0); while (true) { if (s++ > 3) break; } switch (s) { case 1: case 5: s = 0; break; case 6: s++; default: s += 2; } return s; })()',
  ],
  [
    'try',
    '(() => { let s = ""; for (const x of [0, 1, 2]) { try { if (x === 1) throw 1; s += "t"; if (x === 2) continue; s += "u"; } catch { s += "c"; } finally { s += "f"; } s += "e"; } try { s += 1; } finally { s += 2; } try { null.x; } catch ({ message }) { s += message.length; } return s; })()',
  ],
  [
    'async and generators',
    '(() => { const g = function* () { const a = yield 1; if (a) yield 2; else { yield* [3]; } return 4; }; const f = async (x) => { const y = await x; try { await Promise.reject(y); } catch (e) { return await e; } }; async function* h() { for await (const z of [1, f(2)]) yield z; } return async () => { [...g()]; const r = []; for await (const v of h()) r.push(v); await f(1); return r; }; })()',
    run,
  ],
  [
    'conditional chain',
    '(() => [1, 2, 3, 4].map((x) => x > 3 ? 1 : x > 2 ? 2 : x > 1 && x < 9 ? 3 : (x || 7, x ?? 8)))()',
  ],
  ['script value', 'if (1) { 5; } else { 6; }\nfor (const x of [1, 2]) x > 1 ? 1 : 2;\n;'],
  ['directives', "(function () { 'use strict'; return typeof this; })()"],
  [
    'names',
    "(() => { const a = function () {}; const b = () => {}; const o = { c: function () {}, d: () => {}, get g() { return 1 }, set g(v) {}, 's t': () => {}, [1 + 1]: () => {}, 5: () => {}, w: a(() => 1) }; o.e = function () {}; o.e.f = () => {}; o['k'] = () => {}; const z = b || function () {}; const { y = () => {} } = {}; [() => {}]; b(() => {}); (function () {})(); o.x = (1, () => {}); var t = o ? () => {} : 0; let w; w = () => {}; class K { static s = () => {}; #pr() {} static async *gen() {} 'str'() {} constructor() { this.v = function () {}; } } new K(); o.a = K; o.a.prototype.go = function () {}; o.i = (function () { return function () {}; })(); return 1; })()",
  ],
  [
    'a last switch that declares',
    '(() => { const f = (x) => { switch (x) { case 1: { return 1; } case 2: const y = 1; return y; default: return 3; }\n }; const g = (x) => { switch (x) { case 1: return 1; default: return 3; }\n }; return [f(1), g(1)]; })()',
  ],
  [
    'a class never made',
    '(() => { class Box { #v = 1; get v() { return this.#v; } never() { return 1; } } class S extends Box { x; } class T { static q = 1; r = 2; } return typeof Box; })()',
  ],
  [
    'a class never made, at the top',
    'var Box = class { #v = 1; never() { return 1; } };\nvar twice = (x) => x * 2;\ntypeof Box;',
  ],
  [
    'a class of a function never called',
    '(() => { const f = () => { class Box { v = 1; } return new Box(); }; class C { v = 1; } return C; })()',
  ],
  [
    'a loop whose binding a function keeps',
    `(() => { let s = 0; const run = (n, stop) => {
      const kept = []; for (let i = 0; i < n; i++) { kept.push(() => i); if (i === stop) break; if (i > 7) return; } s++;
      for (const o = { i: 0 }; o.i < n;) { kept.push(() => o); o.i++; } s++;
      for (let i = 0; ; i++) { if ((() => i >= n)()) break; if (i > 1) continue; s++; } s++;
      a: for (let i = 0; i < n; i++) { for (let j = 0; j < i; j++) { eval('j'); if (j) continue a; } class Q {} s++; } s++; for (let i = 0; i < n; i++) { ({ m() { return i; } }); } s++;
      for (var i = 0; i < n; i++) { kept.push(() => i); } s++;
    }; run(0); run(3, 1); run(3); run(9); return s; })()`,
  ],
  [
    'for…in over nothing',
    '(() => { let s = 0; const each = (o, stop) => { for (const k in o) { if (stop) return; s++; } s++; let k; for (k in (0, o)) s++; s++; }; each(null); each(undefined); each({}); each({ a: 1 }); each({ a: 1 }, 1); return s; })()',
  ],
  [
    'fields',
    "(() => { class B { constructor() { return B.i ??= this; } } class A extends B { x = 1; } new A(); new A(); class C { f = () => 1; #g = function () {}; h = class {}; } class D { ['y'] } class E { ['f' + 1] = () => 1; z } class F { a\n b = 2 } class H { a\n ['m']() {} } class I { a\n *g() {} } class J { 'q\\u2028' = () => 1 } class K extends B { ['k'] = () => 1 } class G { ['m']() {} x = (1, 2); } const c = new C(); new D(); new E(); new F(); new G(); new H(); new I(); new J(); new K(); new K(); return [c.f.name, c.h.name, new E().f1.name, new G().x, 'x' in new A()].join(); })()",
  ],
  ['hoisted last', '(() => { if (1) { return f(); }\n function f() { return 1; } })()'],
];
describe('small', () => {
  it.each(SMALL)('%s', async (_, source, drive) => {
    const { differ, extra, misnamed } = await compare(source, drive as never);
    expect({ differ, extra, misnamed }).toEqual({ differ: [], extra: [], misnamed: [] });
  });
  // The counter stands in the body: nothing before it can count without changing `length`.
  it('a call that ends in its parameters is counted by V8 alone', async () => {
    const source = '(() => { const f = ({ x }) => x; f({}); try { f(); } catch {} return f; })()';
    const { differ, extra } = await compare(source);
    const at = source.indexOf('({ x })');
    const range = `${at}-${at + 12}:({ x }) => x`;
    expect({ differ, extra }).toEqual({
      differ: [
        {
          v8: { name: 'f', block: true, ranges: [`2:${range}`] },
          ours: { name: 'f', block: true, ranges: [`1:${range}`] },
        },
      ],
      extra: [],
    });
  });
  it('code V8 sees is never reached has no functions', async () => {
    const F = 'F(function d1() {})';
    const rest = 'F(function d2() {})';
    for (const code of [
      `if (false) { ${F} } else ${rest}`,
      `if (!1) ${F}; if (1 > 2) ${rest}`,
      `if (n && false) ${F}; false && ${rest}; true || ${F}; null ?? ${rest}; 1 ?? ${F}; false ? ${F} : ${rest}`,
      `return 1; ${F}; function d3() {} class d4 { m() {} }`,
      `{ throw 1 } ${F}`,
      `if (n) return; else return; ${F}`,
      `if (n) return; ${rest}; if (1) return; ${F}`,
      `a: { break a; ${F} } ${rest}`,
      `for (;;) { break; ${F} } ${rest}; for (;;) { return } ${F}`,
      `while (1) { if (n) break; return } ${rest}`,
      `b: while (1) { while (1) { if (!n) break b; return } ${F} } ${rest}`,
      `while (false) { ${F} } for (; 0; ${F}) { ${F} } ${rest}`,
      `do { return } while (${rest})`,
      `try { return } finally { ${rest} } ${F}`,
      `try { return } catch { ${F} } ${rest}`,
      `try { return } catch { return } ${F}`,
      `switch (n) { case 0: return; ${F} } ${rest}`,
      `switch (n) { case 1: case 0: return; default: return } ${F}`,
      `switch (n) { case 0: break; default: return } ${rest}`,
      `for (const k in { a: 1 }) { continue; ${F} } ${rest}`,
      `if (n === 0) { throw 1 } ${rest}`,
      `do { return 1 } while (n); ${F}`,
      `do { if (n) continue; return 1 } while (n); ${F}`,
      `do { if (n) break; return 1 } while (n); ${rest}`,
      `do { while (1) { if (n) continue; return } } while (n); ${F}`,
      `for (let i = 0; ; i++) { return () => i } ${rest}`,
      `for (let i = 0; ; i++) { return i } ${F}`,
      `for (let i = 0; false; i++) { (() => i)() } ${rest}`,
      `for (let i = 0; false; (() => i)()) { i } ${rest}`,
      `if (1) for (let i = (() => 1)(); !1;) { i } ${rest}; ${F}`,
      `for (let i = 0; 0, false; i++) { (() => i)() } ${rest}`,
      `(() => { a: for (const v of []) continue a; })(); do { return } while (n); ${F}`,
      `a: do { for (;;) { if (n) continue a; return } } while (n); ${rest}`,
      `a: b: do { if (n) continue a; return } while (n); ${rest}`,
      `a: do { do { continue a } while (n); ${F} } while (n); ${rest}`,
      `return 1; switch (n) { case 0: n++; } n ? ${F} : 0; for (;;) n;`,
    ]) {
      const source = `(function f(n) { const F = () => 0; ${code} })`;
      const drive = (f: (n: number) => unknown) => {
        try {
          f(0);
        } catch {}
      };
      const { differ, extra } = await compare(source, drive as never);
      expect({ code, differ, extra }).toEqual({ code, differ: [], extra: [] });
    }
  });
  it.each([
    'const f = (a) => (b) => { return a + b }\n(function () { log(1) })()\nlog(typeof f)',
    'const f = (a) => (b) => { return b }\n[1, 2].forEach(log)\nlog(typeof f)',
    'const f = (a) => (b) => {}\n/x/.test("x") && log(1)',
    'let i = 1; const c = 1\nc && i++\n[1].forEach(log)\nc ? i : i--\n;(() => log(i))()',
    'let i = 1\ni ? i++ : i--\n(() => log(i))()',
    'const n = 5\nlet g = (x) => x && n\n+n\nlog(typeof g)',
    'const h = 0 ? 1 : () => {}\n`${log(2)}`',
    'const g = function* () { yield\n[1, 2].forEach(log); return 1 }\nlog([...g()].length)',
    'class A { f = () => { return 1 }\n["b"]() { return 2 }\nc = 1 ? 0 : () => {}\n*g() { yield 4 }\nstatic s = () => { return 1 }\n["t"]() {} }\nconst a = new A()\nlog(a.f(), a.b(), a.c, [...a.g()][0], A.s())',
    'const t = (x) => { if (x) return x && 1\nelse throw x || 2 }\nlog(t(1))\ntry { t(0) } catch (e) { log(e) }',
    'const o = { a: 1 }\no?.a\n;[1].forEach(log)\ndo log(4)\nwhile (0)\nlog(5)',
  ])('a line end closes what it closed: %#', (source) => {
    const said = (text: string): unknown[] => {
      const all: unknown[] = [];
      try {
        vm.runInThisContext(`(function (log) {${text}\n})`)((...given: unknown[]) =>
          all.push(given),
        );
      } catch (error) {
        all.push(String(error));
      }
      return all;
    };
    const { edits, counters } = planCoverage(source, markOf(source), { ecmaVersion: 'latest' }, 0);
    const counter = class {
      ª: unknown;
      constructor(_: number, value: unknown) {
        this.ª = value;
      }
    };
    cell({ k: new Float64Array(counters), j: counter, l: counter, v: counter, h: [] });
    const native = said(source);
    expect(native).not.toEqual([]);
    expect(said(applyEdits(source, edits).body)).toEqual(native);
  });
  it('a script keeps its value', () => {
    for (const source of [
      '1; if (0) 2;',
      '1; if (1) { 2; }',
      'for (var i = 0; i < 2; i++) i; ;',
      '3; switch (1) { case 1: 4; }',
      '5; { }',
      '5; try { 6; } finally { 7; }',
    ]) {
      const { edits, counters } = planCoverage(
        source,
        markOf(source),
        { ecmaVersion: 'latest' },
        0,
      );
      cell({ k: new Float64Array(counters) });
      expect([source, vm.runInThisContext(applyEdits(source, edits).body)]).toEqual([
        source,
        vm.runInThisContext(source),
      ]);
    }
  });
});

const packages = new URL('../../../../node_modules/.pnpm/', import.meta.url).pathname;
const file = (start: string, name: string) => {
  const directory = fs
    .readdirSync(packages)
    .filter((entry) => entry.startsWith(`${start}@`))
    .at(-1);
  return fs
    .readFileSync(`${packages}${directory}/node_modules/${start.replace('+', '/')}/${name}`, 'utf8')
    .replace(/^#!.*/, '');
};
const commonjs = (text: string) =>
  `(function (exports, require, module, __filename, __dirname) {${text}\n})`;
const load = (use: (made: never) => unknown) => (made: (...all: unknown[]) => void) => {
  const module = { exports: {} };
  made.call(
    module.exports,
    module.exports,
    createRequire(import.meta.url),
    module,
    '/x/x.js',
    '/x',
  );
  return use(module.exports as never);
};
interface Libraries {
  [name: string]: (...all: unknown[]) => unknown;
}
const acorn = () => file('acorn', 'dist/acorn.js');
const LIBRARIES: [string, string, (made: Libraries) => unknown][] = [
  [
    'acorn',
    'dist/acorn.js',
    (m) => {
      m.parse?.(acorn(), { ecmaVersion: 'latest' });
    },
  ],
  [
    '@babel+parser',
    'lib/index.js',
    (m) => {
      m.parse?.(acorn());
      m.parse?.('async function f(a = 1, ...b) { for await (const x of y) { a ??= b?.c?.(1) } }', {
        sourceType: 'module',
        plugins: ['typescript', 'jsx'],
      });
    },
  ],
  [
    'js-yaml',
    'dist/js-yaml.js',
    (m) => {
      m.dump?.(m.load?.('a: 1\nb:\n  - x\n  - {y: "z", w: [1,2]}\nc: |\n  t\nd: 2020-01-01\n'));
    },
  ],
  [
    'typescript',
    'lib/typescript.js',
    (m) => {
      m.transpileModule?.(
        'enum A { b = 1 } const x = <T,>(y: T) => y ?? 1; class Q { constructor(private z: number) {} async *g() { yield* [1]; } }',
        { compilerOptions: { target: 1, module: 1 } },
      );
    },
  ],
];
describe('libraries', () => {
  it.each(LIBRARIES)('%s', { timeout: 100_000 }, async (name, path, use) => {
    const source = commonjs(file(name, path));
    const { functions, names, differ, extra } = await compare(source, load(use as never) as never);
    expect(functions).toBeGreaterThan(100);
    expect({ differ, extra }).toEqual({ differ: [], extra: [] });
    // Two of TypeScript's 16 461 are named otherwise.
    expect(names).toBe(name === 'typescript' ? 2 : 0);
  });
});
