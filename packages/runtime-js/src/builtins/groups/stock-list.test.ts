// The stock list (`ensureRuntimeJsBuiltinsRegistered`): zlib takes base's `zlib: undefined` place,
// so `module.builtinModules` keeps base's order whatever the group's position in the list.
import { listBuiltins } from '@riftydev/io';
import { expect, it } from 'vitest';
import { ensureRuntimeJsBuiltinsRegistered } from '../index.ts';
import { baseBuiltins } from './base.ts';

it("lists base's names in base's order, zlib in its place", () => {
  ensureRuntimeJsBuiltinsRegistered();
  const names = listBuiltins();
  const base = Object.keys(baseBuiltins.builtins);
  expect(names.filter((name) => base.includes(name))).toEqual(
    base.filter((name) => names.includes(name)),
  );
  expect(names.slice(names.indexOf('cluster'), names.indexOf('cluster') + 2)).toEqual([
    'cluster',
    'zlib',
  ]);
});
