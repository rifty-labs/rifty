// ADR-0621: an absence group fills only names no group has; a composed module always wins.
import { expect, it } from 'vitest';
import { netAbsent } from './absent-builtins.ts';
import {
  type BuiltinGroup,
  listBuiltins,
  loadBuiltin,
  registerBuiltins,
} from './builtin-registry.ts';
import { NotImplementedError } from './errors.ts';

it('stands in for an uncomposed module and gives way to a composed one, in either order', () => {
  const composedNet = { composed: 'net' };
  const composedHttp = { composed: 'http' };
  const net: BuiltinGroup = { builtins: { net: () => composedNet } };
  const http: BuiltinGroup = { builtins: { http: () => composedHttp } };

  registerBuiltins([net, netAbsent]);
  expect(loadBuiltin('net')).toBe(composedNet);
  const absentHttp = loadBuiltin('node:http') as Record<string, unknown>;
  expect(() => absentHttp.createServer).toThrow(NotImplementedError);
  expect(listBuiltins()).toEqual(['net', 'http', 'https']);

  registerBuiltins([http]);
  expect(loadBuiltin('http')).toBe(composedHttp);
  expect(() => (loadBuiltin('https') as Record<string, unknown>).get).toThrow(
    "Not implemented: https.get (node:https is not in this sandbox: add the 'net' capability)",
  );
});
