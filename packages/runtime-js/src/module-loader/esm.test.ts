import { MemoryFsSync } from '@riftydev/vfs/internal';
import { Parser, parse } from 'acorn';
import { describe, expect, it, vi } from 'vitest';
import { parseNotingAsync } from './async-context-rewrite.ts';
import { transformEsm } from './esm-ast.ts';
import { collectRoutingEdits } from './function-construct-sites.ts';
import { createModuleLoader } from './loader.ts';

describe('Large module declarations', () => {
  const names = Array.from({ length: 1024 }, (_, i) => `binding${i}`);
  const source = names.map((name) => `export const ${name} = 0;`).join('\n');

  it('does not scan the growing declaration list for every new name', () => {
    const original = Array.prototype.indexOf;
    let scanned = 0;
    Array.prototype.indexOf = function (this: unknown[], name: unknown, from?: number) {
      if (this[0] === 'binding0') scanned += this.length;
      return original.call(this, name, from);
    };
    try {
      transformEsm(source, '/many.mjs');
    } finally {
      Array.prototype.indexOf = original;
    }
    expect(scanned).toBeLessThan(names.length * 8);
  });

  it('keeps the same bindings and diagnostics as Acorn across the whole module', () => {
    for (const tail of [
      'let binding0;',
      'var binding1023;',
      '{ var binding500; }',
      'export { absent };',
      'var v; const v = 1;',
      'const __proto__ = 1; var __proto__;',
      'export { binding0 as a, binding1023 as b };',
      'export { late }; var late; var late;',
      'var v; var v; export { v }; { const binding0 = 2; }',
    ]) {
      const input = `${source}\n${tail}`;
      const diagnostic = (run: () => unknown) => {
        try {
          run();
          return null;
        } catch (error) {
          return (error as Error).message;
        }
      };
      const options = { ecmaVersion: 'latest', sourceType: 'module' } as const;
      expect(
        diagnostic(() => parseNotingAsync(input, options)),
        tail,
      ).toBe(diagnostic(() => parse(input, options)));
    }
  });
});

function routingEdits(source: string, sloppy = false) {
  const program = parse(source, {
    ecmaVersion: 'latest',
    sourceType: sloppy ? 'script' : 'module',
  });
  return collectRoutingEdits(program, { functionConstructor: '$r000000', sloppy });
}

describe('Function-routing walk counts and adversarial positions', () => {
  it('probes and allocates nothing per block or for a non-call node', () => {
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
      let edits: ReturnType<typeof routingEdits>;
      try {
        edits = routingEdits(source);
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
    // The walk makes zero Object.keys calls (only acorn's parseTopLevel calls it once).
    expect(large.objectKeysCalls).toBe(small.objectKeysCalls);
    expect(large.objectKeysCalls).toBeLessThanOrEqual(1);
  });

  it('honours hoisted-var/export shadowing in every position and renames nothing in eval text', () => {
    const check = (source: string) => routingEdits(source);
    for (const call of ['eval', '(0, eval)', 'globalThis.eval'])
      expect(check(`export const a = () => ${call}("Function('return 1')");`)).toEqual([]);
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
    // Exported Function declaration/var shadows global Function at module scope (no rewrite).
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

  it('leaves the names of a sloppy function whose eval may declare Function', () => {
    const names = (source: string) => routingEdits(source, true).map((edit) => edit.start);
    const outer = 'Function("1"); ';
    const declares = 'eval("var Function")';
    expect(
      names(`${outer}function f() { Function("2"); () => Function("3"); ${declares}; }`),
    ).toEqual([0]);
    // Text the loader cannot read keeps the base: only a declaration in it would differ from Node.
    for (const call of [
      'eval("var other")',
      'eval(text)',
      'eval(...texts)',
      'eval()',
      'eval?.(text)',
      '(0, eval)(text)',
      'o.eval(text)',
    ])
      expect(names(`${outer}function f() { ${call}; Function("2"); }`)).toHaveLength(2);
    expect(names(`${outer}${declares}; () => Function("2")`)).toEqual([]);
    expect(routingEdits(`Function("1"); ${declares};`)).toHaveLength(1);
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
      routingEdits(source);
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
    let edits: ReturnType<typeof routingEdits>;
    try {
      edits = routingEdits(
        'Function.bind(null).call(null, "return 1"); Function.bind(null).apply(null, []);',
      );
    } finally {
      Reflect.deleteProperty(proto, 'name');
    }
    expect(edits).toHaveLength(2);
  });

  it('keeps CJS Function-routing walk counts scale-invariant across empty blocks', () => {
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

  it('ignores polluted Object.prototype properties during ESM and CJS routing walks', async () => {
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
      // The walk must not recurse on inherited AST-shaped keys or read inherited scope fields.
      const edits = routingEdits(
        'export function run(x) { return [x + 1, new Function("return 42")()]; }',
      );
      expect(edits).toHaveLength(1);
      expect(edits[0]).toMatchObject({ text: '$r000000' });

      // Full ESM and CJS module loads with polluted Object.prototype must succeed cleanly.
      const vfs = new MemoryFsSync();
      vfs.loadFixture({
        '/work/mod.mjs':
          'export const run = (x) => [x + 1, new Function("return 42")()];\nexport const val = run(1);\n',
        '/work/mod.cjs':
          'function run(x) { return [x + 1, new Function("return 42")()]; }\nmodule.exports = run(1);\n',
      });
      const loader = createModuleLoader(vfs, { cwd: '/work' });
      const esmNs = (await loader.import('/work/mod.mjs', '/work/__entry__.mjs')) as {
        val: number[];
      };
      expect(esmNs.val).toEqual([2, 42]);
      expect(loader.require('/work/mod.cjs', '/work/__entry__.cjs')).toEqual([2, 42]);
    } finally {
      for (const key of pollutedKeys) {
        delete proto[key];
      }
    }
  });

  it('parses once across routing and transform on cold load, zero times on AST cache hit, and nests explicit EsmEdit wraps cleanly', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/package.json': JSON.stringify({ type: 'module' }),
      '/work/keys.mjs': [
        "export const safeKey = '__rifty4bTestKey';",
        "export const getSafeKey = async () => '__rifty4bAsyncKey';",
      ].join('\n'),
      '/work/entry.mjs': [
        "import { safeKey, getSafeKey } from './keys.mjs';",
        'export const runFn = () => new Function("return import(\'./keys.mjs\')")();',
        'globalThis[safeKey] = 42;',
        'globalThis[await getSafeKey()] = 7;',
        'export const values = [globalThis[safeKey], globalThis.__rifty4bAsyncKey];',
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
      };
      expect(first.values).toEqual([42, 7]);
      // Exactly 1 acorn parse for entry.mjs + 1 for keys.mjs (was 2 for entry.mjs + 1 for keys.mjs = 3).
      expect(parseSpy).toHaveBeenCalledTimes(2);
      await expect(first.runFn()).resolves.toMatchObject({ safeKey: '__rifty4bTestKey' });

      // Registry-only invalidation re-executes entry.mjs via esmAstCache with 0 new parses.
      const beforeReload = parseSpy.mock.calls.length;
      loader.registry.invalidate('/work/entry.mjs');
      const again = (await loader.loadById('/work/entry.mjs', true)) as typeof first;
      expect(again.values).toEqual([42, 7]);
      expect(parseSpy).toHaveBeenCalledTimes(beforeReload);
      await expect(again.runFn()).resolves.toMatchObject({ safeKey: '__rifty4bTestKey' });
    } finally {
      Reflect.deleteProperty(proto, 'open');
      Reflect.deleteProperty(globalThis, '__rifty4bTestKey');
      Reflect.deleteProperty(globalThis, '__rifty4bAsyncKey');
      parseSpy.mockRestore();
    }
  });

  it('routes changed source at a cached id and never caches a failure', async () => {
    const vfs = new MemoryFsSync();
    const id = '/work/entry.mjs';
    vfs.loadFixture({ [id]: 'export const value = 1;' });
    const loader = createModuleLoader(vfs, { cwd: '/work' });
    expect((await loader.loadById(id, true)).value).toBe(1);

    vfs.loadFixture({ [id]: 'export const value = new Function(;' });
    const parseSpy = vi.spyOn(Parser.prototype, 'parse');
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        loader.registry.invalidate(id);
        await expect(loader.loadById(id, true)).rejects.toThrow(/Unexpected token/);
      }
      expect(parseSpy).toHaveBeenCalledTimes(2);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('a relative URL from a directory is of a file in it', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/m.mjs': 'export default "/"', '/work/m.mjs': 'export default "/work"' });
    const loader = createModuleLoader(vfs, { cwd: '/work' });
    for (const from of [undefined, '/work', '/work/'])
      expect((await loader.import('./m.mjs?a', from)).default).toBe('/work');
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
});
