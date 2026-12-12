import { beforeAll, describe, expect, it } from 'vitest';
import {
  installTransferGuard,
  isMarkedAsUntransferable,
  markAsUntransferable,
} from './untransferable.ts';

type TransferableBuffer = ArrayBuffer & {
  readonly detached: boolean;
  transfer(newLength?: unknown): ArrayBuffer;
  transferToFixedLength(newLength?: unknown): ArrayBuffer;
};

const asTransferable = (b: ArrayBuffer): TransferableBuffer => b as TransferableBuffer;

describe('untransferable ArrayBuffer#transfer guard order', () => {
  beforeAll(() => {
    installTransferGuard();
  });

  it('refuses transfer when newLength valueOf() marks the buffer mid-call', () => {
    for (const method of ['transfer', 'transferToFixedLength'] as const) {
      const b = asTransferable(new Uint8Array([23, 1]).buffer);
      let calls = 0;
      expect(() =>
        b[method]({
          valueOf() {
            calls++;
            markAsUntransferable(b);
            return 2;
          },
        }),
      ).toThrow(TypeError);
      expect(calls).toBe(1);
      expect(b.detached).toBe(false);
      expect(new Uint8Array(b)[0]).toBe(23);
      expect(isMarkedAsUntransferable(b)).toBe(true);
    }
  });

  it('throws TypeError on non-ArrayBuffer receiver before coercing newLength', () => {
    let calls = 0;
    expect(() =>
      (ArrayBuffer.prototype as TransferableBuffer).transfer.call(
        {},
        {
          valueOf() {
            calls++;
            return 1;
          },
        },
      ),
    ).toThrow(TypeError);
    expect(calls).toBe(0);
  });

  it('throws RangeError for negative newLength even on a marked buffer', () => {
    const b = asTransferable(new ArrayBuffer(4));
    markAsUntransferable(b);
    let calls = 0;
    expect(() =>
      b.transfer({
        valueOf() {
          calls++;
          return -1;
        },
      }),
    ).toThrow(RangeError);
    expect(calls).toBe(1);
    expect(b.detached).toBe(false);
  });

  it('coerces newLength valueOf() exactly once on a normal transfer', () => {
    const b = asTransferable(new Uint8Array([9, 8, 7, 6]).buffer);
    let calls = 0;
    const next = b.transfer({
      valueOf() {
        calls++;
        return 2;
      },
    });
    expect(calls).toBe(1);
    expect(b.detached).toBe(true);
    expect(next.byteLength).toBe(2);
    expect(Array.from(new Uint8Array(next))).toEqual([9, 8]);
  });

  it('reports native detached TypeError when a marked buffer is already detached', () => {
    const b = asTransferable(new ArrayBuffer(4));
    b.transfer();
    markAsUntransferable(b);
    expect(() => b.transfer()).toThrow(/detached/i);
  });

  it('rejects BigInt and Symbol newLength via ToNumber before detaching or mark check', () => {
    for (const method of ['transfer', 'transferToFixedLength'] as const) {
      for (const arg of [1n, Object(1n), { valueOf: () => 1n }, Symbol('len')]) {
        const b = asTransferable(new ArrayBuffer(3));
        expect(() => b[method](arg)).toThrow(TypeError);
        expect(b.detached).toBe(false);
        const marked = asTransferable(new ArrayBuffer(3));
        markAsUntransferable(marked);
        expect(() => marked[method](arg)).toThrow(/convert .* to a number/i);
        expect(marked.detached).toBe(false);
      }
    }
  });

  it('handles NaN, -0, and Infinity per ToIndex', () => {
    for (const zeroish of [Number.NaN, -0]) {
      const b = asTransferable(new ArrayBuffer(3));
      const next = b.transfer(zeroish);
      expect(b.detached).toBe(true);
      expect(next.byteLength).toBe(0);
    }
    const b = asTransferable(new ArrayBuffer(3));
    expect(() => b.transfer(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(b.detached).toBe(false);
  });
});
