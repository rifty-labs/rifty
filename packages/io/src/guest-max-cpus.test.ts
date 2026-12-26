import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GUEST_MAX_CPUS,
  guestMaxCpus,
  inheritGuestMaxCpus,
  inheritedGuestMaxCpus,
  validateGuestMaxCpus,
} from './guest-max-cpus.ts';
import { realmRecord } from './realm-record.ts';

describe('guest maxCpus (ADR-0629)', () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, '4', null, 4n, {}])(
    'refuses %s at config time, never clamps it',
    (value) => {
      expect(() => validateGuestMaxCpus(value, 'maxCpus')).toThrow(
        new TypeError('maxCpus must be a positive integer'),
      );
    },
  );

  it.each([1, 4, 256])('admits %s unchanged', (value) => {
    expect(validateGuestMaxCpus(value, 'maxCpus')).toBe(value);
  });

  // One realm: rows run in order, the realm's cap is set once.
  it('defaults to 4, takes the first inherited cap, keeps it', () => {
    expect(DEFAULT_GUEST_MAX_CPUS).toBe(4);
    inheritGuestMaxCpus(undefined);
    expect(inheritedGuestMaxCpus()).toBeUndefined();
    expect(guestMaxCpus()).toBe(4);
    expect(() => inheritGuestMaxCpus(0)).toThrow(TypeError);
    expect(inheritedGuestMaxCpus()).toBeUndefined();
    inheritGuestMaxCpus(6);
    inheritGuestMaxCpus(2);
    expect(guestMaxCpus()).toBe(6);
    expect(inheritedGuestMaxCpus()).toBe(6);
    expect(() =>
      Reflect.deleteProperty(realmRecord, Symbol.for('rifty.host.guest-max-cpus.v1')),
    ).not.toThrow();
    expect(guestMaxCpus()).toBe(6);
  });
});
