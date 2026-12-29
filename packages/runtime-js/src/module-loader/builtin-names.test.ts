import { afterEach, expect, it, vi } from 'vitest';
import { addBuiltinNames, takeBuiltinNames } from './builtin-names.ts';

afterEach(() => vi.restoreAllMocks());

it('names are taken and read with the intrinsics of before the program', () => {
  const builtin = { sep: '/' };
  const names = new Set<string>();
  const broken = () => {
    throw new Error('replaced');
  };
  vi.spyOn(Object, 'keys').mockImplementation(broken);
  for (const { prototype } of [Map, WeakMap]) {
    vi.spyOn(prototype, 'get').mockImplementation(broken);
    vi.spyOn(prototype, 'has').mockImplementation(broken);
    vi.spyOn(prototype, 'set').mockImplementation(broken);
  }
  let error: unknown;
  try {
    takeBuiltinNames(builtin);
    addBuiltinNames(names, 'node:path', builtin);
  } catch (thrown) {
    error = thrown;
  }
  vi.restoreAllMocks();
  expect([error, ...names]).toEqual([undefined, 'sep', '_makeLong']);
});
