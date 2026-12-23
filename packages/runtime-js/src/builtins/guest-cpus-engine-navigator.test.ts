/**
 * ADR-0629, the real reading: the accessor installed over Node's own `Navigator` getter (its
 * receiver check is the engine's private-field brand). Own file: the install is once per realm.
 */
import os from 'node:os';
import { expect, it } from 'vitest';
import { installGuestHardwareConcurrency } from './guest-cpus.ts';
import { availableParallelism, cpus } from './os.ts';

it("Node's navigator: same place and descriptor, engine receiver check, answers the count", () => {
  const seen = Math.min(os.availableParallelism(), 4);
  const proto = Object.getPrototypeOf(navigator) as object;
  const before = Object.getOwnPropertyDescriptor(proto, 'hardwareConcurrency');
  installGuestHardwareConcurrency();
  const after = Object.getOwnPropertyDescriptor(proto, 'hardwareConcurrency');
  expect(after?.get).not.toBe(before?.get);
  expect(after).toEqual({ ...before, get: after?.get });
  expect(after?.get?.name).toBe('get hardwareConcurrency');
  expect(Reflect.ownKeys(navigator)).toEqual([]);
  expect(navigator.hardwareConcurrency).toBe(seen);
  expect(availableParallelism()).toBe(seen);
  expect(cpus()).toHaveLength(seen);
  expect(() => after?.get?.call({})).toThrow(TypeError);
});
