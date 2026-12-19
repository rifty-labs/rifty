// ADR-0621: each group's absence stands in for exactly its modules.
import { netAbsent, sqliteAbsent } from '@riftydev/io';
import { expect, it } from 'vitest';
import { netBuiltins } from './builtins.ts';
import { sqliteBuiltins } from './sqlite/builtins.ts';

it('an absence group names the modules of its group, in order', () => {
  expect(Object.keys(netAbsent.builtins)).toEqual(Object.keys(netBuiltins.builtins));
  expect(Object.keys(sqliteAbsent.builtins)).toEqual(Object.keys(sqliteBuiltins.builtins));
});
