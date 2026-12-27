/**
 * ADR-0629: a guest sees min(host logical cores, cap). The host reading is supplied at the OS
 * boundary (the engine's `navigator.hardwareConcurrency`) except in the real-reading row. One
 * realm: the cap and the installed accessor are set once, so rows run in file order.
 */
import os from 'node:os';
import { inheritGuestMaxCpus } from '@riftydev/io';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { guestCpuCount, installGuestHardwareConcurrency } from './guest-cpus.ts';
import { availableParallelism, cpus } from './os.ts';

const TOOLCHAIN_REALM = Symbol.for('rifty.runtime-js.sandbox-toolchain.v1');

/** An engine navigator: the accessor on its prototype, with a receiver check. */
function engineNavigator(cores: number) {
  class WorkerNavigator {
    get hardwareConcurrency(): number {
      if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation');
      return cores;
    }
  }
  return { WorkerNavigator, navigator: new WorkerNavigator() };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, TOOLCHAIN_REALM);
  vi.unstubAllGlobals();
});

describe('guest CPU count (ADR-0629)', () => {
  it('real reading: min(the machine, 4)', () => {
    const machine = os.availableParallelism();
    expect(availableParallelism()).toBe(Math.min(machine, 4));
    expect(cpus()).toHaveLength(Math.min(machine, 4));
  });

  it.each([
    [1, 1],
    [2, 2],
    [4, 4],
    [20, 4],
  ])('default cap: host %i → %i', (host, seen) => {
    vi.stubGlobal('navigator', engineNavigator(host).navigator);
    expect(guestCpuCount()).toBe(seen);
    expect(availableParallelism()).toBe(seen);
    expect(cpus()).toHaveLength(seen);
  });

  it('a toolchain realm reports 1 whatever the host', () => {
    vi.stubGlobal('navigator', engineNavigator(20).navigator);
    Object.defineProperty(globalThis, TOOLCHAIN_REALM, { value: true, configurable: true });
    expect(availableParallelism()).toBe(1);
    expect(cpus()).toHaveLength(1);
  });

  it.each([
    [1, 1], // the cap above the host
    [2, 2],
    [20, 2],
  ])('inherited cap 2: host %i → %i', (host, seen) => {
    inheritGuestMaxCpus(2);
    vi.stubGlobal('navigator', engineNavigator(host).navigator);
    expect(availableParallelism()).toBe(seen);
    expect(cpus()).toHaveLength(seen);
  });

  it("the guest's navigator agrees, keeps its accessor's place, name and receiver check", () => {
    const { WorkerNavigator, navigator } = engineNavigator(20);
    vi.stubGlobal('navigator', navigator);
    const before = Object.getOwnPropertyDescriptor(
      WorkerNavigator.prototype,
      'hardwareConcurrency',
    );
    installGuestHardwareConcurrency();
    installGuestHardwareConcurrency();
    const after = Object.getOwnPropertyDescriptor(WorkerNavigator.prototype, 'hardwareConcurrency');
    expect(after).toEqual({ ...before, get: after?.get });
    expect(after?.get?.name).toBe('get hardwareConcurrency');
    expect(Reflect.ownKeys(navigator)).toEqual([]);
    expect(navigator.hardwareConcurrency).toBe(2);
    expect(availableParallelism()).toBe(2);
    expect(cpus()).toHaveLength(2);
    expect(() => after?.get?.call({})).toThrow(new TypeError('Illegal invocation'));
    // A test environment (vitest's jsdom) puts its own `navigator` on the global.
    vi.stubGlobal('navigator', { hardwareConcurrency: 1 });
    expect(availableParallelism()).toBe(2);
    vi.stubGlobal('navigator', navigator);
    Object.defineProperty(globalThis, TOOLCHAIN_REALM, { value: true, configurable: true });
    expect(navigator.hardwareConcurrency).toBe(1);
  });
});
