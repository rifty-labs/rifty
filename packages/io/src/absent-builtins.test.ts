// ADR-0621: an absence group fills only names no group has; a composed module always wins.
import { expect, it, vi } from 'vitest';
import {
  childProcessAbsent,
  netAbsent,
  sqliteAbsent,
  vmAbsent,
  wasiAbsent,
} from './absent-builtins.ts';
import {
  type BuiltinGroup,
  connectHttpTls,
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
  const absentHttp = loadBuiltin('node:http') as Record<string, () => unknown>;
  expect(typeof absentHttp.createServer).toBe('function');
  expect(() => absentHttp.createServer?.()).toThrow(NotImplementedError);
  expect(() => absentHttp.STATUS_CODES).toThrow(NotImplementedError);
  expect(listBuiltins()).toEqual(['net', 'http', 'https', '_http_common']);

  registerBuiltins([http]);
  expect(loadBuiltin('http')).toBe(composedHttp);
  expect(() => (loadBuiltin('https') as Record<string, () => unknown>).get?.()).toThrow(
    "Not implemented: https.get (node:https is not in this sandbox: add the 'net' capability)",
  );
});

it("names net on base's tls.connect, net's route, when no group registered it", () => {
  registerBuiltins([netAbsent]);
  expect(() => connectHttpTls?.(443, 'example.invalid')).toThrow(
    "Not implemented: tls.connect (node:net is not in this sandbox: add the 'net' capability)",
  );
});

it("names readline on base's FileHandle.readLines, readline's route, and gives way to the group in either order", async () => {
  const refusal =
    "Not implemented: FileHandle.readLines (node:readline is not in this sandbox: add the 'readline' capability)";
  const Interface = class {};
  // Absence first, then the group's registration: the group's.
  vi.resetModules();
  let registry = await import('./builtin-registry.ts');
  let absent = await import('./absent-builtins.ts');
  registry.registerBuiltins([absent.readlineAbsent]);
  expect(() => registry.readLinesInterface?.()).toThrow(refusal);
  registry.registerReadLines(() => Interface);
  expect(registry.readLinesInterface?.()).toBe(Interface);
  // The group first: its absence listed after replaces nothing.
  vi.resetModules();
  registry = await import('./builtin-registry.ts');
  absent = await import('./absent-builtins.ts');
  registry.registerReadLines(() => Interface);
  registry.registerBuiltins([absent.readlineAbsent]);
  expect(registry.readLinesInterface?.()).toBe(Interface);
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
  expect(() => (childProcess as Record<string, () => unknown>).spawn?.()).toThrow(
    NotImplementedError,
  );
});

it('a write through an object that inherits the module defines its own property, as Node', () => {
  const https = (netAbsent.builtins.https as () => Record<string, unknown>)();
  const request = () => 'wrapped';
  for (const name of ['request', 'globalAgent']) {
    const wrapped = Object.create(https) as Record<string, unknown>;
    wrapped[name] = request;
    expect(Object.getOwnPropertyDescriptor(wrapped, name), name).toEqual({
      value: request,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  // On the module itself: a function member is Node's writable data, an object member throws.
  https.request = request;
  expect(https.request).toBe(request);
  expect(() => {
    https.globalAgent = request;
  }).toThrow(NotImplementedError);
});

it('a write through an heir ignores a guest-installed `Object.prototype.get`, as Node', () => {
  const https = loadBuiltin('https') as Record<string, unknown>;
  const wrapped = Object.create(https) as Record<string, unknown>;
  const proto = Object.prototype as { get?: () => unknown };
  proto.get = () => 42;
  try {
    wrapped.globalAgent = 1;
  } finally {
    Reflect.deleteProperty(proto, 'get');
  }
  expect(Object.getOwnPropertyDescriptor(wrapped, 'globalAgent')?.value).toBe(1);
});

it('builds its stand-ins with the guest’s intrinsics replaced before the first load', () => {
  registerBuiltins([wasiAbsent, childProcessAbsent]);
  const proto = Object.prototype as { value?: unknown; get?: unknown };
  const saved = {
    bind: Function.prototype.bind,
    apply: Reflect.apply,
    defineProperty: Object.defineProperty,
    symbolFor: Symbol.for,
  };
  let wasi: Record<string, unknown>;
  let childProcess: Record<string, Record<symbol, unknown>>;
  const broken = () => {
    throw new Error('guest intrinsic');
  };
  proto.value = 1;
  proto.get = broken;
  Function.prototype.bind = broken;
  Reflect.apply = broken;
  Object.defineProperty = broken;
  Symbol.for = broken;
  try {
    wasi = loadBuiltin('wasi') as Record<string, unknown>;
    childProcess = loadBuiltin('child_process') as Record<string, Record<symbol, unknown>>;
  } finally {
    Reflect.deleteProperty(proto, 'value');
    Reflect.deleteProperty(proto, 'get');
    Object.assign(Function.prototype, { bind: saved.bind });
    Object.assign(Reflect, { apply: saved.apply });
    Object.assign(Object, { defineProperty: saved.defineProperty });
    Object.assign(Symbol, { for: saved.symbolFor });
  }
  const WASI = wasi.WASI as new () => unknown;
  expect([typeof WASI, WASI.name, WASI.length]).toEqual(['function', 'WASI', 0]);
  expect(() => new WASI()).toThrow(NotImplementedError);
  expect(() => WASI.prototype).toThrow(NotImplementedError);
  const custom = childProcess.exec?.[Symbol.for('nodejs.util.promisify.custom')];
  expect(typeof custom).toBe('function');
});

it('gives an alias its earlier name’s stand-in with guest index accessors on `Array.prototype`', () => {
  const load = netAbsent.builtins.net as () => Record<string, unknown>;
  const indexes = Array.from({ length: 64 }, (_, i) => String(i));
  for (const index of indexes)
    Object.defineProperty(Array.prototype, index, {
      get: () => 'guest',
      set() {},
      configurable: true,
    });
  let net: Record<string, unknown>;
  try {
    net = load();
  } finally {
    for (const index of indexes) Reflect.deleteProperty(Array.prototype, index);
  }
  expect(typeof net.Socket).toBe('function');
  expect(net.Stream).toBe(net.Socket);
});

it('throws by name on use while a guest-installed `Object.prototype.get` / `set` holds', () => {
  const https = loadBuiltin('https') as Record<string, () => unknown>;
  const proto = Object.prototype as { get?: () => unknown; set?: (v: unknown) => void };
  for (const key of ['get', 'set'] as const) {
    for (const [feature, use] of [
      ['https.globalAgent', () => https.globalAgent],
      ['https.request', () => https.request?.()],
    ] as const) {
      proto[key] = () => 42;
      let thrown: unknown;
      try {
        use();
      } catch (error) {
        thrown = error;
      } finally {
        Reflect.deleteProperty(proto, key);
      }
      expect(thrown, key).toBeInstanceOf(NotImplementedError);
      expect((thrown as NotImplementedError).feature, key).toBe(feature);
    }
  }
});

it("a function whose call gives a promise in Node rejects by name at call and `new`, by the realm's Promise", async () => {
  const custom = Symbol.for('nodejs.util.promisify.custom');
  const load = (group: BuiltinGroup, module: string) =>
    (group.builtins[module] as () => Record<string, Record<symbol, unknown>>)();
  const childProcess = load(childProcessAbsent, 'child_process');
  const uses = [
    ['vm.measureMemory', load(vmAbsent, 'vm').measureMemory, 'vm'],
    ['sqlite.backup', load(sqliteAbsent, 'sqlite').backup, 'sqlite'],
    [
      'child_process.exec[Symbol(nodejs.util.promisify.custom)]',
      childProcess.exec?.[custom],
      'child-process',
    ],
    [
      'child_process.execFile[Symbol(nodejs.util.promisify.custom)]',
      childProcess.execFile?.[custom],
      'child-process',
    ],
  ] as const;
  const intrinsic = Promise;
  for (const [feature, fn, capability] of uses) {
    const why = `node:${feature.split('.')[0]} is not in this sandbox: add the '${capability}' capability`;
    const f = fn as (...args: unknown[]) => Promise<unknown>;
    // A guest's `Promise` replaced before the call changes nothing.
    let called: unknown;
    let made: unknown;
    globalThis.Promise = (() => {}) as unknown as PromiseConstructor;
    try {
      called = f();
      made = new (f as unknown as new () => unknown)();
    } finally {
      globalThis.Promise = intrinsic;
    }
    for (const promise of [called, made]) {
      expect(promise, feature).toBeInstanceOf(intrinsic);
      await expect(promise, feature).rejects.toThrow(`Not implemented: ${feature} (${why})`);
      // Node's `exec` promise carries its `child`: a read of it throws by name too.
      const child = () => (promise as { child?: unknown }).child;
      if (capability === 'child-process')
        expect(child, feature).toThrow(`Not implemented: ${feature}`);
      else expect(child(), feature).toBeUndefined();
    }
  }
});
