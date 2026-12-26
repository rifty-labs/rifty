// ADR-0621 §2: every name of every absence group against live Node v24.16.0 (this process's own
// modules). A function reads as a stand-in with Node's shape whose call and `new` throw by name;
// any other value throws on read; the listed differences are pinned here as such.
import fs from 'node:fs';
import { getBuiltinModule } from 'node:process';
import { fileURLToPath } from 'node:url';
import { types } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  childProcessAbsent,
  fetchAbsent,
  netAbsent,
  readlineAbsent,
  sqliteAbsent,
  vmAbsent,
  wasiAbsent,
  webStreamsAbsent,
  workerThreadsAbsent,
  zlibAbsent,
} from './absent-builtins.ts';
import {
  type BuiltinGroup,
  loadBuiltin,
  registerBuiltins,
  webStreams,
} from './builtin-registry.ts';
import { NotImplementedError } from './errors.ts';
import {
  Duplex,
  PassThrough,
  Readable,
  Transform,
  Writable,
  createHostStreams,
} from './streams/host.ts';

type Fn = ((...args: unknown[]) => unknown) & Record<PropertyKey, unknown>;

const GROUPS: Record<string, BuiltinGroup> = {
  'child-process': childProcessAbsent,
  'worker-threads': workerThreadsAbsent,
  vm: vmAbsent,
  wasi: wasiAbsent,
  net: netAbsent,
  sqlite: sqliteAbsent,
  zlib: zlibAbsent,
  readline: readlineAbsent,
  'web-streams': webStreamsAbsent,
};

function outcome(run: () => unknown): string {
  try {
    return `value ${String(run())}`;
  } catch (error) {
    return error instanceof NotImplementedError
      ? `gap ${error.feature}`
      : `throws ${(error as Error).constructor.name}`;
  }
}

/** `[[Construct]]` by a trapping Proxy: no read of `prototype`, whose read throws here. */
const isConstructor = (fn: unknown) =>
  outcome(
    () => new (new Proxy(fn as Fn, { construct: () => ({}) }) as unknown as new () => object)(),
  ) === 'value [object Object]';
const sub = (feature: string, key: PropertyKey) =>
  typeof key === 'symbol' ? `${feature}[${String(key)}]` : `${feature}.${key}`;
/**
 * Node's functions whose call gives a promise, not being async (generator's `PROMISE_FUNCTIONS`),
 * each with a call of Node's that does nothing (a missing cwd or directory: no program starts, no
 * file is written): its stand-in's call and `new` reject by name (goal I5).
 */
const MISSING = '/rifty-absent-dir';
const PROMISE_CALLS: Record<string, (node: Fn) => unknown> = {
  'vm.measureMemory': (f) => f(),
  'sqlite.backup': (f) => {
    const { DatabaseSync } = getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    return f(new DatabaseSync(':memory:'), `${MISSING}/backup.db`);
  },
  'child_process.exec[Symbol(nodejs.util.promisify.custom)]': (f) => f('true', { cwd: MISSING }),
  'child_process.execFile[Symbol(nodejs.util.promisify.custom)]': (f) =>
    f('true', [], { cwd: MISSING }),
};
/** Listed features whose promise in Node has an own `child` (`exec`'s): its stand-in's throws on read. */
const withChild = new Set<string>();
/** Node's call gives a promise: async, or listed and its call checked against Node here. */
function givesPromise(node: Fn, feature: string): boolean {
  const call = PROMISE_CALLS[feature];
  if (call === undefined) return types.isAsyncFunction(node);
  const made = call(node);
  expect(made, feature).toBeInstanceOf(Promise);
  if (Object.hasOwn(made as object, 'child')) withChild.add(feature);
  // Settles on its own (`measureMemory` at a later GC): nothing waits on it.
  (made as Promise<unknown>).catch(() => {});
  return true;
}
const shape = ({ writable, enumerable, configurable }: PropertyDescriptor) => ({
  writable,
  enumerable,
  configurable,
});

/**
 * A call's outcome; Node's async or promise-returning function's by what its promise settles to,
 * a throw at the call being none of Node's.
 */
async function called(run: () => unknown, promise: boolean): Promise<string> {
  if (!promise) return outcome(run);
  let made: unknown;
  try {
    made = run();
  } catch (error) {
    return `throws at the call: ${outcome(() => {
      throw error;
    })}`;
  }
  if (!(made instanceof Promise)) return `no promise: ${String(made)}`;
  try {
    return `value ${String(await made)}`;
  } catch (error) {
    return outcome(() => {
      throw error;
    });
  }
}

/**
 * Node's function `node` against its stand-in `absent`, own keys recursively. `promise`: Node's
 * returns a promise from its call and `new` (`fetch`, `PROMISE_CALLS`), so its stand-in rejects.
 */
async function expectStandIn(
  node: Fn,
  absent: Fn,
  feature: string,
  promise = givesPromise(node, feature),
): Promise<void> {
  expect(typeof absent, feature).toBe('function');
  expect([absent.name, absent.length], feature).toEqual([node.name, node.length]);
  expect(Reflect.ownKeys(absent), feature).toEqual(Reflect.ownKeys(node));
  expect(isConstructor(absent), feature).toBe(isConstructor(node));
  for (const key of ['length', 'name'])
    expect(Object.getOwnPropertyDescriptor(absent, key), feature).toEqual({
      ...Object.getOwnPropertyDescriptor(node, key),
      value: absent[key],
    });
  // Call and `new`: by name. Node's class throws TypeError on a call: here the gap comes first.
  // Node's async or promise-returning function rejects: its stand-in's promise, by name.
  expect(await called(() => absent(), promise), feature).toBe(`gap ${feature}`);
  if (promise) {
    // Node's promise's own `child` (`exec`'s): a read of the stand-in's throws by name.
    const made = absent() as Promise<unknown> & { child?: unknown };
    made.catch(() => {});
    expect(
      outcome(() => made.child),
      feature,
    ).toBe(withChild.has(feature) ? `gap ${feature}` : 'value undefined');
  }
  expect(types.isAsyncFunction(absent), feature).toBe(types.isAsyncFunction(node));
  if (isConstructor(node)) {
    expect(
      await called(() => new (absent as unknown as new () => unknown)(), promise),
      feature,
    ).toBe(`gap ${feature}`);
    // `extends` reads `prototype`: an object in Node, so its read throws.
    expect(
      outcome(() => class extends (absent as unknown as new () => object) {}),
      feature,
    ).toBe(`gap ${feature}.prototype`);
  } else
    expect(
      outcome(() => Reflect.construct(absent, [])),
      feature,
    ).toBe('throws TypeError');
  // No object the sandbox makes derives from it: `false` as Node's for a plain one; without
  // `prototype`, TypeError as Node's.
  expect(
    outcome(() => ({}) instanceof absent),
    feature,
  ).toBe(outcome(() => ({}) instanceof node));
  // Listed differences: source text and [[Prototype]] (an async function's: Node's).
  expect(Function.prototype.toString.call(absent), feature).toBe(
    types.isAsyncFunction(node) ? 'async () => use()' : 'function () { [native code] }',
  );
  expect(Object.getPrototypeOf(absent), feature).toBe(
    types.isAsyncFunction(node) ? Object.getPrototypeOf(node) : Function.prototype,
  );
  expect(Object.isExtensible(absent), feature).toBe(Object.isExtensible(node));
  for (const key of Reflect.ownKeys(node).slice(2)) {
    const n = Object.getOwnPropertyDescriptor(node, key) as PropertyDescriptor;
    const a = Object.getOwnPropertyDescriptor(absent, key) as PropertyDescriptor;
    if (typeof n.value === 'function') {
      expect(shape(a), sub(feature, key)).toEqual(shape(n));
      expect(absent[key], sub(feature, key)).toBe(a.value);
      await expectStandIn(n.value as Fn, a.value as Fn, sub(feature, key));
      continue;
    }
    // Not a function in Node (`prototype`, a constant): an accessor whose read throws.
    expect([a.enumerable, a.configurable], sub(feature, key)).toEqual([
      n.enumerable,
      n.configurable,
    ]);
    expect(typeof a.get, sub(feature, key)).toBe('function');
    expect(
      outcome(() => absent[key]),
      sub(feature, key),
    ).toBe(`gap ${sub(feature, key)}`);
  }
}

const globalsOf = (value: unknown) =>
  Object.getOwnPropertyNames(globalThis).filter((name) => {
    try {
      return (globalThis as Record<string, unknown>)[name] === value;
    } catch {
      return false;
    }
  });

describe.each(Object.entries(GROUPS))('%s absent', (capability, group) => {
  it.each(Object.keys(group.builtins))('node:%s: each name as Node’s', async (module) => {
    const node = getBuiltinModule(`node:${module}`) as Record<string, unknown>;
    const load = group.builtins[module] as () => Record<string, Fn>;
    const absent = load();
    const why = `node:${module} is not in this sandbox: add the '${capability}' capability`;
    const standIns = new Map<unknown, unknown>();
    const firstName = new Map<unknown, string>();
    const sharedWithGlobals: string[] = [];
    for (const name of Object.getOwnPropertyNames(node)) {
      const feature = `${module}.${name}`;
      const n = Object.getOwnPropertyDescriptor(node, name) as PropertyDescriptor;
      const a = Object.getOwnPropertyDescriptor(absent, name) as PropertyDescriptor;
      const value = 'value' in n ? n.value : node[name];
      if (typeof value !== 'function') {
        expect(
          outcome(() => absent[name]),
          feature,
        ).toBe(`gap ${feature}`);
        // A write through an heir: Node's writable takes it, a read-only one throws by name.
        const writable = n.writable !== false;
        expect(
          outcome(() => Reflect.set(Object.create(load()), name, 1)),
          feature,
        ).toBe(writable ? 'value true' : `gap ${feature}`);
        continue;
      }
      const standIn = absent[name] as Fn;
      // Identity: two reads, two names Node gives one function under (`net.Stream`).
      expect(absent[name], feature).toBe(standIn);
      if (standIns.has(value)) expect(standIn, feature).toBe(standIns.get(value));
      else await expectStandIn(value as Fn, standIn, feature);
      standIns.set(value, standIn);
      if (!firstName.has(value)) firstName.set(value, name);
      expect([...new Set(standIns.values())].length, feature).toBe(standIns.size);
      if (globalsOf(value).length > 0) sharedWithGlobals.push(name);
      expect([a.enumerable, a.configurable], feature).toEqual([n.enumerable, n.configurable]);
      if ('value' in n) expect(shape(a), feature).toEqual(shape(n));
      // Node's lazy accessor (`net.BlockList`, `http.WebSocket`) stays one, getter only, giving
      // the stand-in.
      else {
        expect([typeof a.get, a.set], feature).toEqual(['function', n.set]);
        expect(a.get?.call(absent), feature).toBe(standIn);
      }
      // Writes and delete: Node's attributes, so Node's outcome; an heir of a fresh module each.
      expect(
        outcome(() => Reflect.set(Object.create(load()), name, 1)),
        feature,
      ).toBe(outcome(() => Reflect.set(Object.create(node), name, 1)));
      expect(Reflect.deleteProperty(load(), name), feature).toBe(n.configurable);
      // An alias's stand-in names the first of Node's names for it (`net.Socket` for `Stream`).
      expect(await called(() => standIn(), givesPromise(value as Fn, feature)), feature).toBe(
        `gap ${module}.${firstName.get(value)}`,
      );
    }
    const first = Object.keys(absent).find((name) => typeof node[name] === 'function');
    if (first)
      expect(() => absent[first]?.()).toThrow(`Not implemented: ${module}.${first} (${why})`);
    // Listed difference: a function Node shares with a global is a stand-in, not the global.
    for (const name of sharedWithGlobals)
      expect(globalsOf(absent[name]), `${module}.${name}`).toEqual([]);
    expect(sharedWithGlobals).toEqual(
      {
        worker_threads: ['MessagePort', 'MessageChannel', 'BroadcastChannel'],
        http: ['WebSocket', 'CloseEvent', 'MessageEvent'],
        // Each is its global in Node: the installer makes the global this stand-in (below).
        'stream/web': Object.keys(node),
      }[module] ?? [],
    );
  });
});

// Node's fetch globals (ADR-0621 §2 applied to globals): each against this process's own global.
describe('fetch absent', () => {
  it('each global as Node’s, assigned over the host’s; its use names the capability', async () => {
    const names = ['Request', 'Response', 'Headers', 'FormData', 'fetch'];
    // The host's globals with Node's attributes (a browser's IDL ones are the same).
    const target: Record<string, unknown> = Object.defineProperties(
      {},
      Object.fromEntries(
        names.map((name) => [
          name,
          { ...Object.getOwnPropertyDescriptor(globalThis, name), value: () => 'host' },
        ]),
      ),
    );
    fetchAbsent(target);
    expect(Reflect.ownKeys(target)).toEqual(names);
    for (const name of names) {
      const node = (globalThis as unknown as Record<string, Fn>)[name] as Fn;
      // Node's returns a promise from a call that fails (`fetch`), or throws (the classes).
      const promise =
        outcome(() => (node() as Promise<unknown>).catch(() => {})) === 'value [object Promise]';
      await expectStandIn(node, target[name] as Fn, name, promise);
      // Assigned: the host's own attributes stay, as Node's fetch assigns its classes: Node's.
      expect(
        shape(Object.getOwnPropertyDescriptor(target, name) as PropertyDescriptor),
        name,
      ).toEqual(shape(Object.getOwnPropertyDescriptor(globalThis, name) as PropertyDescriptor));
    }
    // Node's never throws at the call: `fetch(u).catch(fallback)` runs its fallback.
    await expect(
      (target.fetch as Fn)('https://example.invalid/') as Promise<unknown>,
    ).rejects.toThrow(
      "Not implemented: fetch (Node's fetch is not in this sandbox: add the 'fetch' capability)",
    );
  });
});

// Node's web streams, a module and its globals (ADR-0621 amendment 2026-12-26), installed in this
// realm and put back: each global is the module's own stand-in, as Node's global is its export; the
// owners that stay (`Blob`, the stream core's classes) keep them, each member a stand-in.
describe('web streams absent', () => {
  const nodeStream = getBuiltinModule('node:stream') as unknown as Record<string, Fn>;
  const core = { Readable, Writable, Duplex } as unknown as Record<string, Fn>;
  const why = "node:stream/web is not in this sandbox: add the 'web-streams' capability";
  it('the globals are the module’s stand-ins, toWeb/fromWeb and Blob’s stream refused, under Node’s attributes', async () => {
    const realm = globalThis as unknown as Record<string, unknown>;
    const names = Object.keys(getBuiltinModule('node:stream/web') as object);
    const owners: [object, string][] = [
      ...names.map((name): [object, string] => [globalThis, name]),
      [Blob.prototype, 'stream'],
      ...['Readable', 'Writable', 'Duplex'].flatMap((cls) =>
        ['fromWeb', 'toWeb'].map((key): [object, string] => [core[cls] as object, key]),
      ),
    ];
    const had = owners.map(([owner, key]) => Object.getOwnPropertyDescriptor(owner, key));
    try {
      registerBuiltins([webStreamsAbsent]);
      expect(webStreams?.absent).toBe(true);
      webStreams?.install();
      const module = loadBuiltin('stream/web') as Record<string, Fn>;
      for (const [i, name] of names.entries()) {
        // One stand-in under both names, the global with Node's global's attributes.
        expect(realm[name], name).toBe(module[name]);
        expect(
          shape(Object.getOwnPropertyDescriptor(globalThis, name) as PropertyDescriptor),
          name,
        ).toEqual(shape(had[i] as PropertyDescriptor));
      }
      expect(() => new (realm.ReadableStream as new () => unknown)()).toThrow(
        `Not implemented: stream/web.ReadableStream (${why})`,
      );
      expect(() => (realm.ReadableStream as { from: Fn }).from([])).toThrow(
        `Not implemented: stream/web.ReadableStream.from (${why})`,
      );
      // Blob's own: a method of a global the sandbox keeps; File inherits it, as Node's.
      const blobStream = had[names.length]?.value as Fn;
      await expectStandIn(
        blobStream,
        Blob.prototype.stream as unknown as Fn,
        'Blob.prototype.stream',
      );
      expect(
        shape(Object.getOwnPropertyDescriptor(Blob.prototype, 'stream') as PropertyDescriptor),
      ).toEqual(shape(had[names.length] as PropertyDescriptor));
      expect(Object.hasOwn(File.prototype, 'stream')).toBe(false);
      expect(() => new File(['x'], 'x').stream()).toThrow(
        `Not implemented: Blob.prototype.stream (${why})`,
      );
      // The stream core's statics: each class's own, Node's attributes; heirs inherit Duplex's.
      for (const cls of ['Readable', 'Writable', 'Duplex'])
        for (const key of ['fromWeb', 'toWeb']) {
          const feature = `stream.${cls}.${key}`;
          const node = nodeStream[cls]?.[key] as Fn;
          const absent = core[cls]?.[key] as Fn;
          await expectStandIn(node, absent, feature);
          expect(
            shape(Object.getOwnPropertyDescriptor(core[cls] as object, key) as PropertyDescriptor),
            feature,
          ).toEqual(
            shape(
              Object.getOwnPropertyDescriptor(nodeStream[cls] as object, key) as PropertyDescriptor,
            ),
          );
        }
      for (const heir of [Transform, PassThrough] as unknown as Fn[])
        expect([heir.toWeb, heir.fromWeb]).toEqual([core.Duplex?.toWeb, core.Duplex?.fromWeb]);
      expect(() =>
        (core.Readable?.toWeb as Fn)(new (Readable as unknown as new () => object)()),
      ).toThrow(`Not implemented: stream.Readable.toWeb (${why})`);
      // A core made later, a same-realm child process's: its statics refused as it is made.
      const child = createHostStreams(
        { platform: 'linux', nextTick: process.nextTick, emitWarning() {} } as never,
        () => ({ fs, filePromises: fs.promises, fileURLToPath }) as never,
      ).stream as unknown as Record<string, Fn>;
      expect(child.Readable).not.toBe(core.Readable);
      for (const cls of ['Readable', 'Writable', 'Duplex'])
        for (const key of ['fromWeb', 'toWeb'])
          expect(() => (child[cls]?.[key] as Fn)(), `child stream.${cls}.${key}`).toThrow(
            `Not implemented: stream.${cls}.${key} (${why})`,
          );
    } finally {
      for (const [i, [owner, key]] of owners.entries()) {
        const descriptor = had[i];
        if (descriptor) Object.defineProperty(owner, key, descriptor);
      }
    }
  });
});
