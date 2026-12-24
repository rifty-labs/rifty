/**
 * `util.format('%s')` rows declared to differ from Node v24.16.0 (PR #449; every host shares
 * this code; owners in each `describe`). Each pins rifty's text; a fix turns it red, and the
 * row joins parity `util/format-percent-s`.
 */
import { describe, expect, it } from 'vitest';
import '../../../packages/runtime-js/src/builtins/index.ts';
import util from '../../../packages/runtime-js/src/builtins/util.ts';

const format = (v: unknown): string => {
  try {
    return util.format('%s', v);
  } catch (e) {
    return `throw ${(e as Error).message}`;
  }
};

describe('util.format %s: declared rows (runtime-js/format-inspect-proxy-traps)', () => {
  it('a trap throwing on the toString/Symbol.toPrimitive read or own check throws', () => {
    // Node (target read without traps) and rifty before the %s dispatch: `{ a: 1 }`.
    const throwing = (trap: 'get' | 'getOwnPropertyDescriptor', key: PropertyKey) =>
      new Proxy(
        { a: 1 },
        {
          [trap](t: object, k: PropertyKey, r?: unknown) {
            if (k === key) throw new Error(String(trap));
            return trap === 'get' ? Reflect.get(t, k, r) : Reflect.getOwnPropertyDescriptor(t, k);
          },
        },
      );
    expect(format(throwing('get', 'toString'))).toBe('throw get');
    expect(format(throwing('get', Symbol.toPrimitive))).toBe('throw get');
    expect(format(throwing('getOwnPropertyDescriptor', 'toString'))).toBe(
      'throw getOwnPropertyDescriptor',
    );
  });

  it('a walk ending at a Proxy over a null-prototype object prints where Node throws', () => {
    // Node: `TypeError: Cannot convert undefined or null to object` — the value is no Proxy,
    // so its walk goes through the chain's Proxy to null; rifty reads a null end as built-in.
    const value = Object.create(new Proxy(Object.create(null), { get: () => () => 1 }));
    expect(format(value)).toBe('{}');
  });
});
