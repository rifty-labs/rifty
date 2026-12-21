// ADR-0621: each group's absence stands in for exactly its modules.
import { connectHttpTls, netAbsent, registerBuiltins, sqliteAbsent } from '@riftydev/io';
import { expect, it } from 'vitest';
import { netBuiltins } from './builtins.ts';
import { sqliteBuiltins } from './sqlite/builtins.ts';

it('an absence group names the modules of its group, in order', () => {
  expect(Object.keys(netAbsent.builtins)).toEqual(Object.keys(netBuiltins.builtins));
  expect(Object.keys(sqliteAbsent.builtins)).toEqual(Object.keys(sqliteBuiltins.builtins));
});

it("net's tls.connect route stays when netAbsent comes after it", () => {
  registerBuiltins([netBuiltins]);
  const route = connectHttpTls;
  expect(route).toBeTypeOf('function');
  registerBuiltins([netAbsent]);
  expect(connectHttpTls).toBe(route);
});
