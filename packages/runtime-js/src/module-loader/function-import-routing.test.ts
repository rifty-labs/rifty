import { describe, expect, it, vi } from 'vitest';
import { routeConstructor } from './function-import-routing.ts';

function routed() {
  const dynamicImport = vi.fn(async (specifier: unknown) => ({ specifier, value: 'routed' }));
  return { dynamicImport, Routed: routeConstructor(Function, 'function', dynamicImport, '/e.cjs') };
}

describe('Function constructor import routing', () => {
  it('compiles a Tapable-shaped hook as the engine does, without an import()', () => {
    const { dynamicImport, Routed } = routed();
    const hook = new Routed(
      'context, entry',
      `"use strict";
        var _x=this._x;
        var _fn0=_x[0];
        var _result0=_fn0(context, entry);
        return _result0;`,
    );
    const compiledHook = (context: string, entry: string) => `${context}:${entry}`;
    expect(Reflect.apply(hook, { _x: [compiledHook] }, ['ctx', 'main'])).toBe('ctx:main');
    expect(dynamicImport).not.toHaveBeenCalled();
  });

  it('routes a direct eval literal import through a collision-free lexical helper', async () => {
    const { dynamicImport, Routed } = routed();
    const load = new Routed(
      'specifier',
      `
        const __riftyDynamicImport = 'guest-binding';
        return eval('(specifier) => import(specifier)')(specifier).then((namespace) => ({
          binding: __riftyDynamicImport,
          value: namespace.value,
        }));
      `,
    );
    await expect(load('./dep.mjs')).resolves.toEqual({ binding: 'guest-binding', value: 'routed' });
    expect(dynamicImport.mock.calls).toEqual([['./dep.mjs']]);
  });

  it('coerces each argument to a string once, in order', async () => {
    const { dynamicImport, Routed } = routed();
    const seen: string[] = [];
    const text = (value: string) => {
      const toString = () => {
        seen.push(value);
        return value;
      };
      return { toString } as never;
    };
    await new Routed(text('a'), text('b = import("./p.mjs")'), text('return import(a)'))('./x.mjs');
    expect(seen).toEqual(['a', 'b = import("./p.mjs")', 'return import(a)']);
    expect(dynamicImport.mock.calls).toEqual([['./p.mjs'], ['./x.mjs']]);
  });
});
