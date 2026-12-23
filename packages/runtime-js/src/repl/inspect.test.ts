import { format } from '@riftydev/io/internal';
import { describe, expect, it } from 'vitest';
import { notePromiseState } from '../builtins/print-promise.ts';
import { inspect } from './inspect.ts';

describe('inspect', () => {
  it('formats primitives', () => {
    expect(inspect(undefined)).toBe('undefined');
    expect(inspect(null)).toBe('null');
    expect(inspect(42)).toBe('42');
    expect(inspect(true)).toBe('true');
    expect(inspect('hi')).toBe("'hi'");
    // Node renders bigints with a trailing `n` at every depth.
    expect(inspect(3n)).toBe('3n');
    expect(inspect({ a: 3n })).toBe('{ a: 3n }');
    expect(inspect([1n, 2n])).toBe('[ 1n, 2n ]');
  });

  it('formats negative zero as Node does (`-0`, also nested)', () => {
    // Node v24.16.0: `node -e "console.log(-0, [-0], {z: -0})"` → `-0 [ -0 ] { z: -0 }`
    expect(format(-0, [-0], { z: -0 })).toBe('-0 [ -0 ] { z: -0 }');
    expect(inspect(0)).toBe('0');
  });

  it('a Map without its prototype does not throw', () => {
    expect(() => inspect(Object.setPrototypeOf(new Map([[1, 2]]), null))).not.toThrow();
  });

  it('formats arrays', () => {
    expect(inspect([1, 2, 3])).toBe('[ 1, 2, 3 ]');
  });

  it('formats objects', () => {
    expect(inspect({ a: 1, b: 'two' })).toBe("{ a: 1, b: 'two' }");
  });

  it('labels circular refs with Node reference ids', () => {
    const o: Record<string, unknown> = { name: 'root' };
    o.self = o;
    expect(inspect(o)).toBe("<ref *1> { name: 'root', self: [Circular *1] }");
  });

  it("console.log's format passes strings through verbatim", () => {
    expect(format('hello', 1, { a: 1 })).toBe('hello 1 { a: 1 }');
  });

  it('formats functions with name', () => {
    function foo() {}
    expect(inspect(foo)).toBe('[Function: foo]');
  });

  it('formats Error with stack', () => {
    const err = new Error('boom');
    const out = inspect(err);
    expect(out).toContain('Error');
    expect(out).toContain('boom');
  });

  it('prints a rejected eval Error with only the canonical user frame', async () => {
    const error = new Error('print-nope');
    error.stack =
      'Error: print-nope\n    at eval ([eval]:1:16)\n    at /project/runtime-js/loader.ts:1:1';
    const originalStack = error.stack;

    const promise = Promise.reject(error);
    await notePromiseState(promise);
    expect(inspect(promise)).toBe(
      'Promise {\n  <rejected> Error: print-nope\n      at [eval]:1:16\n}',
    );
    expect(error.stack).toBe(originalStack);
  });

  it('does not consult a guest-mutated Promise.resolve while inspecting', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Promise, 'resolve');
    if (descriptor === undefined) throw new Error('Promise.resolve descriptor missing');
    const resolve = Promise.resolve.bind(Promise);
    let calls = 0;
    Object.defineProperty(Promise, 'resolve', {
      ...descriptor,
      value: (value: unknown) => {
        calls += 1;
        return resolve(value);
      },
    });

    const pending = new Promise(() => {});
    let noted: Promise<void>;
    let interceptedCalls: number;
    try {
      noted = notePromiseState(pending);
      interceptedCalls = calls;
    } finally {
      Object.defineProperty(Promise, 'resolve', descriptor);
    }
    await noted;
    expect(inspect(pending)).toBe('Promise { <pending> }');
    expect(interceptedCalls).toBe(0);
  });
});
