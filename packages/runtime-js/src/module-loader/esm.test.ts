/**
 * Unit tests for the ESM execute path's TS-on-import strip step
 * (feature 02-ts-on-import-graph, T3).
 *
 * The strip hook is injected (ADR-0052): when present, `.ts`/`.tsx`/`.jsx`
 * source is transformed before the AST ESM rewriter parses it. This file locks
 * the NO-HOOK half: a `.ts`/`.tsx`/`.jsx` module reached with NO
 * `transformSource` configured must throw a DIRECTED, honest error
 * (`/TS transform not configured/`) rather than falling through to acorn and
 * dying with an opaque SYNTAX_ERROR (no silent stub, no opaque parse failure).
 */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { Parser, parse } from 'acorn';
import { describe, expect, it, vi } from 'vitest';
import { collectEsmFunctionRoutingEdits } from './esm.ts';
import { routeFunctionConstructSites } from './function-construct-sites.ts';
import { createModuleLoader } from './loader.ts';

function guardEdits(source: string, id: string, key: string, fn: string) {
  const program = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  return collectEsmFunctionRoutingEdits(source, program, id, key, fn);
}

describe('executeEsm TS-on-import strip step', () => {
  it('throws a directed error when a .ts module is executed with no transformSource', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      // type:module so .ts classifies ESM (ADR-0053 D2).
      '/work/package.json': JSON.stringify({ type: 'module' }),
      // Raw TS that acorn cannot parse: a type annotation on a const.
      '/work/main.ts': 'export const x: number = 1;\n',
    });

    // NO transformSource configured.
    const loader = createModuleLoader(vfs, { cwd: '/work' });

    await expect(loader.import('./main.ts', '/work/__entry__.ts')).rejects.toThrow(
      /TS transform not configured/,
    );
  });
});

describe('ESM Function-routing guard walk counts and adversarial positions', () => {
  it('gates routeFunctionConstructSites on Call/New/TaggedTemplate, lazily allocates Sets, and avoids Object.keys', () => {
    // Non-call AST nodes must short-circuit before calling isShadowed.
    let shadowedChecks = 0;
    const dummyEdits: { start: number; end: number; text: string }[] = [];
    routeFunctionConstructSites(
      { type: 'Identifier', start: 0, end: 1, name: 'x' },
      () => {
        shadowedChecks += 1;
        return false;
      },
      '$r000000',
      dummyEdits,
    );
    expect(shadowedChecks).toBe(0);
    expect(dummyEdits).toEqual([]);

    const measure = (blockCount: number) => {
      const blocks = Array.from({ length: blockCount }, (_, i) => `{ x = ${i} + 1; }`).join('\n');
      const source = [
        'const g = globalThis;',
        'export function run(x) {',
        blocks,
        '  return [new Function("return 1"), Function`return 2`];',
        '}',
        'export { g };',
      ].join('\n');

      const keysSpy = vi.spyOn(Object, 'keys');
      const OriginalSet = globalThis.Set;
      const origHas = Set.prototype.has;
      let setAllocations = 0;
      let reflectChecks = 0;
      let functionChecks = 0;
      const CountingSet = new Proxy(OriginalSet, {
        construct(target, args, newTarget) {
          setAllocations += 1;
          return Reflect.construct(target, args, newTarget);
        },
      });
      Set.prototype.has = function (this: Set<unknown>, value: unknown): boolean {
        if (value === 'Reflect') reflectChecks += 1;
        if (value === 'Function') functionChecks += 1;
        return origHas.call(this, value);
      };
      globalThis.Set = CountingSet;
      let edits: ReturnType<typeof guardEdits>;
      try {
        edits = guardEdits(source, '/work/guard-counts.mjs', '__riftyGlobalKey', '$r000000');
      } finally {
        globalThis.Set = OriginalSet;
        Set.prototype.has = origHas;
      }
      const objectKeysCalls = keysSpy.mock.calls.length;
      keysSpy.mockRestore();
      expect(edits).toHaveLength(2);
      return { setAllocations, reflectChecks, functionChecks, objectKeysCalls };
    };

    const small = measure(2);
    const large = measure(40);
    // No Reflect.* call -> zero Reflect shadow probes (was 1 per AST node per scope).
    expect(large.reflectChecks).toBe(0);
    // Adding 38 empty blocks adds zero Function shadow probes and zero Set allocations.
    expect(large.functionChecks).toBe(small.functionChecks);
    expect(large.setAllocations).toBe(small.setAllocations);
    expect(large.setAllocations).toBeLessThanOrEqual(4);
    // Guard walk and var-hoist prepass make zero Object.keys calls (only acorn's parseTopLevel calls it once).
    expect(large.objectKeysCalls).toBe(small.objectKeysCalls);
    expect(large.objectKeysCalls).toBeLessThanOrEqual(1);
  });

  it('preserves eval/Function ceilings and hoisted-var/export shadowing in every position', () => {
    const check = (source: string) =>
      guardEdits(source, '/work/adv.mjs', '__riftyGlobalKey', '$r000000');

    // Direct eval with import() is allowed; Function text in direct/indirect/aliased/global eval throws.
    expect(check('export const a = () => eval("import(\'./x.mjs\')");')).toEqual([]);
    expect(() => check('export const a = () => eval("Function");')).toThrow(
      /esm-dynamic-function-scope/,
    );
    expect(() => check('export const a = () => (0, eval)("Function");')).toThrow(
      /esm-dynamic-function-scope/,
    );
    expect(() => check('export const a = () => globalThis.eval("Function");')).toThrow(
      /esm-dynamic-function-scope/,
    );
    expect(() => check('const e = eval; export const a = () => e("Function");')).toThrow(
      /esm-dynamic-function-scope/,
    );
    // A second, unshadowed call proves the module was parsed and walked.
    for (const binding of [
      'if (c) { var Reflect; }',
      'switch (c) { case 1: var Reflect; }',
      'try {} catch { var Reflect; }',
    ]) {
      const source = `export function f(c) { Reflect.apply(Function, null, []); ${binding} } Function("x");`;
      expect(check(source)).toEqual([
        {
          start: source.lastIndexOf('Function'),
          end: source.lastIndexOf('Function') + 8,
          text: '$r000000',
        },
      ]);
    }
    // Exported Function declaration/var shadows global Function at module scope (no rewrite, no throw).
    expect(check('export var Function = (s) => s; export const r = new Function("x");')).toEqual(
      [],
    );
    expect(
      check('export function Function(s) { return s; } export const r = Function("x");'),
    ).toEqual([]);
    // Every routed Function shape still emits the exact $r000000 replacement.
    for (const expr of [
      'new Function("return 1")',
      'Function("return 1")',
      'Function?.("return 1")',
      'Function`return 1`',
      'Function.call(null, "return 1")',
      'Function.apply(null, ["return 1"])',
      'Function.bind(null)("return 1")',
      'new (Function.bind(null))("return 1")',
      'Function.bind(null).call(null, "return 1")',
      'Function.bind(null).apply(null, ["return 1"])',
      'Reflect.apply(Function, null, ["return 1"])',
      'Reflect.construct(Function, ["return 1"])',
    ]) {
      const edits = check(`export const x = () => ${expr};`);
      expect(edits, expr).toHaveLength(1);
      expect(edits[0], expr).toMatchObject({ text: '$r000000' });
    }
  });

  it('checks shadowed eval in non-strict CJS, where eval bindings are legal', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/param.cjs': 'module.exports = (function(eval) { return eval("Function"); })(s => s);',
      '/work/var.cjs': 'if (true) { var eval = s => s; } module.exports = eval("Function");',
    });
    const loader = createModuleLoader(vfs, { cwd: '/work' });
    for (const file of ['param', 'var']) {
      expect(loader.require(`/work/${file}.cjs`, '/work/entry.cjs')).toBe('Function');
    }
  });

  it('keeps destructured aliases separate when a guest replaces Set.clear', () => {
    const source =
      'const [g] = [globalThis]; function f() { if (typeof g === "function") return g("Function"); }';
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/work/aliases.cjs': source });
    const loader = createModuleLoader(vfs, { cwd: '/work' });
    const clear = Set.prototype.clear;
    try {
      Set.prototype.clear = () => {};
      guardEdits(source, '/work/aliases.mjs', '__key', '$r000000');
      loader.require('/work/aliases.cjs', '/work/entry.cjs');
    } finally {
      Set.prototype.clear = clear;
    }
  });

  it('does not read an inherited name on a bound call when checking Reflect', () => {
    const proto = Object.prototype as Record<string, unknown>;
    Object.defineProperty(proto, 'name', {
      configurable: true,
      get() {
        throw new Error('inherited name');
      },
      set(value: unknown) {
        Object.defineProperty(this, 'name', {
          value,
          configurable: true,
          writable: true,
          enumerable: true,
        });
      },
    });
    let edits: ReturnType<typeof guardEdits>;
    try {
      edits = guardEdits(
        'Function.bind(null).call(null, "return 1"); Function.bind(null).apply(null, []);',
        '/work/bound.mjs',
        '__key',
        '$r000000',
      );
    } finally {
      Reflect.deleteProperty(proto, 'name');
    }
    expect(edits).toHaveLength(2);
  });

  it('keeps CJS Function-routing guard walk counts scale-invariant across empty blocks', () => {
    const measureCjs = (blockCount: number) => {
      const blocks = Array.from({ length: blockCount }, (_, i) => `{ x = ${i} + 1; }`).join('\n');
      const vfs = new MemoryFsSync();
      vfs.loadFixture({
        '/work/mod.cjs': [
          'function run(x) {',
          blocks,
          '  return new Function("return 42")();',
          '}',
          'module.exports = run(0);',
        ].join('\n'),
      });
      const loader = createModuleLoader(vfs, { cwd: '/work' });

      const OriginalSet = globalThis.Set;
      const origHas = Set.prototype.has;
      let setAllocations = 0;
      let reflectChecks = 0;
      let functionChecks = 0;
      const CountingSet = new Proxy(OriginalSet, {
        construct(target, args, newTarget) {
          setAllocations += 1;
          return Reflect.construct(target, args, newTarget);
        },
      });
      Set.prototype.has = function (this: Set<unknown>, value: unknown): boolean {
        if (value === 'Reflect') reflectChecks += 1;
        if (value === 'Function') functionChecks += 1;
        return origHas.call(this, value);
      };
      globalThis.Set = CountingSet;
      let result: unknown;
      try {
        result = loader.require('/work/mod.cjs', '/work/__entry__.cjs');
      } finally {
        globalThis.Set = OriginalSet;
        Set.prototype.has = origHas;
      }
      expect(result).toBe(42);
      return { setAllocations, reflectChecks, functionChecks };
    };

    const small = measureCjs(2);
    const large = measureCjs(40);
    expect(large.reflectChecks).toBe(0);
    expect(large.functionChecks).toBe(small.functionChecks);
    expect(large.setAllocations).toBe(small.setAllocations);
  });

  it('ignores polluted Object.prototype properties during ESM and CJS guard walks', async () => {
    const proto = Object.prototype as Record<string, unknown>;
    const pollutedKeys = [
      '__riftyAstNode',
      'bindings',
      'globalAliases',
      'maybeFunctionAliases',
      'maybeDerivedFunctionAliases',
      'maybeEvalAliases',
    ] as const;
    proto.__riftyAstNode = { type: 'Synthetic' };
    proto.bindings = new Set(['Function', 'Reflect', 'eval']);
    proto.globalAliases = new Set(['x']);
    proto.maybeFunctionAliases = new Set(['x']);
    proto.maybeDerivedFunctionAliases = new Set(['x']);
    proto.maybeEvalAliases = new Set(['x']);

    try {
      // ESM guard must not recurse on inherited AST-shaped keys or read inherited scope fields.
      const edits = guardEdits(
        'export function run(x) { return [x + 1, new Function("return 42")()]; }',
        '/work/polluted.mjs',
        '__riftyGlobalKey',
        '$r000000',
      );
      expect(edits).toHaveLength(1);
      expect(edits[0]).toMatchObject({ text: '$r000000' });
      expect(() =>
        guardEdits(
          'export const f = () => eval("Function");',
          '/work/polluted-eval.mjs',
          '__riftyGlobalKey',
          '$r000000',
        ),
      ).toThrow(/esm-dynamic-function-scope/);

      // Full ESM and CJS module loads with polluted Object.prototype must succeed cleanly.
      const vfs = new MemoryFsSync();
      vfs.loadFixture({
        '/work/mod.mjs':
          'export const run = (x) => [x + 1, new Function("return 42")()];\nexport const val = run(1);\n',
        '/work/mod.cjs':
          'function run(x) { return [x + 1, new Function("return 42")()]; }\nmodule.exports = run(1);\n',
        '/work/eval-bad.cjs': 'module.exports = () => eval("Function");\n',
      });
      const loader = createModuleLoader(vfs, { cwd: '/work' });
      const esmNs = (await loader.import('/work/mod.mjs', '/work/__entry__.mjs')) as {
        val: number[];
      };
      expect(esmNs.val).toEqual([2, 42]);
      expect(loader.require('/work/mod.cjs', '/work/__entry__.cjs')).toEqual([2, 42]);
      expect(() => loader.require('/work/eval-bad.cjs', '/work/__entry__.cjs')).toThrow(
        /cjs-dynamic-function-scope/,
      );
    } finally {
      for (const key of pollutedKeys) {
        delete proto[key];
      }
    }
  });

  it('parses once across guard and transform on cold load, zero times on AST cache hit, and nests explicit EsmEdit wraps cleanly', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/package.json': JSON.stringify({ type: 'module' }),
      '/work/keys.mjs': [
        "export const safeKey = '__rifty4bTestKey';",
        "export const badKey = 'Function';",
        "export const getSafeKey = async () => '__rifty4bAsyncKey';",
      ].join('\n'),
      '/work/entry.mjs': [
        "import { safeKey, badKey, getSafeKey } from './keys.mjs';",
        'export const runFn = () => new Function("return import(\'./keys.mjs\')")();',
        'globalThis[safeKey] = 42;',
        'globalThis[await getSafeKey()] = 7;',
        'export const values = [globalThis[safeKey], globalThis.__rifty4bAsyncKey];',
        'export const tryBad = () => { globalThis[badKey] = 1; };',
      ].join('\n'),
    });

    const parseSpy = vi.spyOn(Parser.prototype, 'parse');
    const proto = Object.prototype as Record<string, unknown>;
    proto.open = 'polluted';
    try {
      const loader = createModuleLoader(vfs, { cwd: '/work' });
      const first = (await loader.import('/work/entry.mjs', '/work/__entry__.mjs')) as {
        values: number[];
        runFn: () => Promise<{ safeKey: string }>;
        tryBad: () => void;
      };
      expect(first.values).toEqual([42, 7]);
      // Exactly 1 acorn parse for entry.mjs + 1 for keys.mjs (was 2 for entry.mjs + 1 for keys.mjs = 3).
      expect(parseSpy).toHaveBeenCalledTimes(2);
      await expect(first.runFn()).resolves.toMatchObject({ safeKey: '__rifty4bTestKey' });
      expect(() => first.tryBad()).toThrow(/esm-global-function-assignment/);

      // Registry-only invalidation re-executes entry.mjs via esmAstCache with 0 new parses.
      const beforeReload = parseSpy.mock.calls.length;
      loader.registry.invalidate('/work/entry.mjs');
      const again = (await loader.loadById('/work/entry.mjs', true)) as typeof first;
      expect(again.values).toEqual([42, 7]);
      expect(parseSpy).toHaveBeenCalledTimes(beforeReload);
      await expect(again.runFn()).resolves.toMatchObject({ safeKey: '__rifty4bTestKey' });
      expect(() => again.tryBad()).toThrow(/esm-global-function-assignment/);
    } finally {
      Reflect.deleteProperty(proto, 'open');
      Reflect.deleteProperty(globalThis, '__rifty4bTestKey');
      Reflect.deleteProperty(globalThis, '__rifty4bAsyncKey');
      parseSpy.mockRestore();
    }
  });

  it('checks changed source at a cached id and never caches a routing failure', async () => {
    const vfs = new MemoryFsSync();
    const id = '/work/entry.mjs';
    vfs.loadFixture({ [id]: 'export const value = 1;' });
    const loader = createModuleLoader(vfs, { cwd: '/work' });
    expect((await loader.loadById(id, true)).value).toBe(1);

    vfs.loadFixture({ [id]: 'export const value = () => globalThis.Function;' });
    const parseSpy = vi.spyOn(Parser.prototype, 'parse');
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        loader.registry.invalidate(id);
        await expect(loader.loadById(id, true)).rejects.toThrow(/esm-global-function-assignment/);
      }
      expect(parseSpy).toHaveBeenCalledTimes(2);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('keeps the ESM syntax-error stack frames unchanged through cachedTransformEsm', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/bad.mjs': 'export const x = 1;\nexport const = ;\n',
    });
    const loader = createModuleLoader(vfs, { cwd: '/work' });
    let caught: Error | undefined;
    try {
      await loader.import('/work/bad.mjs', '/work/__entry__.mjs');
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeDefined();
    const frames = (caught?.stack ?? '')
      .split('\n')
      .slice(1, 4)
      .map((line) =>
        line
          .trim()
          .split(' (')[0]
          ?.replace(/^at Module\./, 'at '),
      );
    expect(frames).toEqual(['at transformEsm', 'at cachedTransformEsm', 'at finishPreparation']);
  });

  it('keeps the ESM routing-guard failure frames unchanged: the guard callback right under transformEsm', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/work/g.mjs': 'export const f = globalThis.Function;\n' });
    const loader = createModuleLoader(vfs, { cwd: '/work' });
    const caught = await loader.import('/work/g.mjs', '/work/__entry__.mjs').then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    const frames = (caught?.stack ?? '')
      .split('\n')
      .slice(1)
      .map((line) =>
        line
          .trim()
          .split(' (')[0]
          ?.replace(/^at Module\./, 'at '),
      );
    const guard = frames.indexOf('at collectEsmFunctionRoutingEdits');
    expect(guard).toBeGreaterThan(-1);
    expect(frames.slice(guard + 2, guard + 4)).toEqual([
      'at transformEsm',
      'at cachedTransformEsm',
    ]);
  });
});
