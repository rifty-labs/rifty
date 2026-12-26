/**
 * A `VfsError` takes stack frames, except one made while {@link withFramelessVfsErrors} runs its
 * call synchronously: then it is the same real `Error` with no frames.
 */
import { types } from 'node:util';
import { describe, expect, it } from 'vitest';
import { VfsError, withFramelessVfsErrors } from './errors.ts';

const made = <T>(make: () => T): T => make();
const framed = (e: Error) => /\n {4}at /.test(String(e.stack));

describe('VfsError frames', () => {
  it('takes frames outside a frameless call', () => {
    const e = made(function callerFrame() {
      return new VfsError('ENOENT', '/x');
    });
    expect(e.stack).toMatch(/^VfsError: ENOENT: \/x\n {4}at /);
    expect(e.stack).toContain('callerFrame');
  });

  it('takes none inside one, and stays a real Error', () => {
    const reference = new VfsError('ENOENT', '/x', undefined, { cause: 1 });
    const limit = Error.stackTraceLimit;
    const e = withFramelessVfsErrors(() => new VfsError('ENOENT', '/x', undefined, { cause: 1 }));
    expect(e.stack).toBe('VfsError: ENOENT: /x');
    expect(Error.stackTraceLimit).toBe(limit);
    expect(e).toBeInstanceOf(VfsError);
    expect((Error as unknown as { isError(v: unknown): boolean }).isError(e)).toBe(true);
    expect(types.isNativeError(e)).toBe(true);
    expect(Reflect.ownKeys(e)).toEqual(Reflect.ownKeys(reference));
    expect([e.code, e.path, e.message, e.cause]).toEqual(['ENOENT', '/x', 'ENOENT: /x', 1]);
    expect(structuredClone(e)).toMatchObject({ message: 'ENOENT: /x', stack: e.stack });
    expect(framed(new Error('other'))).toBe(true);
  });

  it('is its call: result, throw, nesting, and nothing after it', () => {
    expect(withFramelessVfsErrors(() => 7)).toBe(7);
    let thrown: unknown;
    try {
      withFramelessVfsErrors(() => {
        throw new VfsError('ENOENT', '/x');
      });
    } catch (error) {
      thrown = error;
    }
    expect(framed(thrown as Error)).toBe(false);
    expect(framed(new VfsError('ENOENT', '/after-throw'))).toBe(true);
    const inner: Error[] = [];
    withFramelessVfsErrors(() => {
      withFramelessVfsErrors(() => inner.push(new VfsError('ENOENT', '/inner')));
      inner.push(new VfsError('ENOENT', '/outer-after-inner'));
    });
    expect(inner.map(framed)).toEqual([false, false]);
    expect(framed(new VfsError('ENOENT', '/after-nest'))).toBe(true);
  });

  it('is not open across a thenable its call returns', async () => {
    const later = withFramelessVfsErrors(async () => {
      await null;
      return new VfsError('ENOENT', '/after-await');
    });
    expect(framed(await later)).toBe(true);
  });

  it('puts `Error.stackTraceLimit` back when `super()` throws', () => {
    const limit = Error.stackTraceLimit;
    const options = {
      get cause(): unknown {
        throw new Error('cause getter');
      },
    };
    expect(() =>
      withFramelessVfsErrors(() => new VfsError('ENOENT', '/x', undefined, options)),
    ).toThrow('cause getter');
    expect(Error.stackTraceLimit).toBe(limit);
  });

  it('keeps frames, and throws nothing, where `Error.stackTraceLimit` is read-only', () => {
    const before = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit') as PropertyDescriptor;
    Object.defineProperty(Error, 'stackTraceLimit', { ...before, writable: false });
    try {
      const e = withFramelessVfsErrors(() => new VfsError('ENOENT', '/x'));
      expect(e.stack).toMatch(/^VfsError: ENOENT: \/x\n {4}at /);
    } finally {
      Object.defineProperty(Error, 'stackTraceLimit', before);
    }
  });
});
