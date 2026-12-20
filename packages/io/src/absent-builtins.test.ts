// ADR-0621: an absence group fills only names no group has; a composed module always wins.
import { expect, it } from 'vitest';
import { childProcessAbsent, netAbsent, wasiAbsent } from './absent-builtins.ts';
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

it('builds Node’s names with the guest’s array iterator replaced before the first load', () => {
  registerBuiltins([childProcessAbsent]);
  const iterator = Array.prototype[Symbol.iterator];
  let childProcess: object;
  try {
    Array.prototype[Symbol.iterator] = function* () {} as typeof iterator;
    childProcess = loadBuiltin('child_process') as object;
  } finally {
    Array.prototype[Symbol.iterator] = iterator;
  }
  expect(Object.keys(childProcess)).toContain('spawn');
  expect(() => (childProcess as Record<string, unknown>).spawn).toThrow(NotImplementedError);
});

it('a write through an object that inherits the module defines its own property, as Node', () => {
  const https = loadBuiltin('https') as Record<string, unknown>;
  const wrapped = Object.create(https) as Record<string, unknown>;
  const request = () => 'wrapped';
  wrapped.request = request;
  expect(Object.getOwnPropertyDescriptor(wrapped, 'request')).toEqual({
    value: request,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  expect(() => {
    https.request = request;
  }).toThrow(NotImplementedError);
});

it('a write through an heir ignores a guest-installed `Object.prototype.get`, as Node', () => {
  const https = loadBuiltin('https') as Record<string, unknown>;
  const wrapped = Object.create(https) as Record<string, unknown>;
  const proto = Object.prototype as { get?: () => unknown };
  proto.get = () => 42;
  try {
    wrapped.request = 1;
  } finally {
    Reflect.deleteProperty(proto, 'get');
  }
  expect(Object.getOwnPropertyDescriptor(wrapped, 'request')?.value).toBe(1);
});

it('builds its accessors with a guest-installed `Object.prototype.value` before the first load', () => {
  registerBuiltins([wasiAbsent]);
  const proto = Object.prototype as { value?: unknown };
  let wasi: object;
  proto.value = 1;
  try {
    wasi = loadBuiltin('wasi') as object;
  } finally {
    Reflect.deleteProperty(proto, 'value');
  }
  expect(() => (wasi as Record<string, unknown>).WASI).toThrow(NotImplementedError);
});

it('throws by name on use while a guest-installed `Object.prototype.get` / `set` holds', () => {
  const https = loadBuiltin('https') as Record<string, unknown>;
  const proto = Object.prototype as { get?: () => unknown; set?: (v: unknown) => void };
  for (const key of ['get', 'set'] as const) {
    proto[key] = () => 42;
    let thrown: unknown;
    try {
      https.request;
    } catch (error) {
      thrown = error;
    } finally {
      Reflect.deleteProperty(proto, key);
    }
    expect(thrown, key).toBeInstanceOf(NotImplementedError);
    expect((thrown as NotImplementedError).feature, key).toBe('https.request');
  }
});
