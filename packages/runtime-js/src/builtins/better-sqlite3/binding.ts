/// <reference path="./emnapi.d.ts" />
/**
 * `better_sqlite3.node` (ADR-0743): the native part of better-sqlite3 13, whose `src/` and SQLite are the wasm
 * this file is a section of, over Node-API by `emnapi` and rifty's files by `vfs.ts`.
 */
import { NotImplementedError } from '@riftydev/io';
import { createNapiModule } from 'emnapi-core';
import { createContext } from 'emnapi-runtime';
import type { SqliteFileHost } from './file-host.ts';
import { createVfs } from './vfs.ts';

type AnyFunction = (...args: unknown[]) => unknown;
interface Native {
  Database: new (...args: unknown[]) => { prepare: AnyFunction };
  initialize(...given: unknown[]): void;
}

/** `lib/database.js` of 13, which hands these to the addon. */
const arrayFactory = (...values: unknown[]) => values;
function arrayAppender(array: unknown[], ...values: unknown[]): void {
  const offset = array.length;
  for (let i = 0; i < values.length; ++i) array[offset + i] = values[i];
}
const rowFactory =
  (...keys: string[]) =>
  (...values: unknown[]) => {
    const row: Record<string, unknown> = {};
    for (let i = 0; i < keys.length; ++i)
      if (keys[i] === '__proto__')
        Object.defineProperty(row, '__proto__', {
          value: values[i],
          writable: true,
          enumerable: true,
          configurable: true,
        });
      else row[keys[i] as string] = values[i];
    return row;
  };
const recordFactory = (value: unknown) => ({ value, done: false });

/** libc's: the clock, the seed and an empty environment; it has no files. */
function wasi(module: WebAssembly.Module, view: () => DataView): Record<string, AnyFunction> {
  const BADF = 8;
  const calls: Record<string, (...args: number[]) => number> = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module))
    if (from === 'wasi_snapshot_preview1') calls[name] = () => BADF;
  calls.clock_time_get = (_id, _precision, out = 0) => {
    view().setBigUint64(out, BigInt(Math.trunc(Date.now() * 1e6)), true);
    return 0;
  };
  calls.environ_sizes_get = (count = 0, size = 0) => {
    view().setUint32(count, 0, true);
    view().setUint32(size, 0, true);
    return 0;
  };
  calls.environ_get = () => 0;
  calls.random_get = (at = 0, length = 0) => {
    const { buffer } = view();
    crypto.getRandomValues(new Uint8Array(buffer, at, length));
    return 0;
  };
  return calls as Record<string, AnyFunction>;
}

/** Node-API's status: the addon copies. A view of the wasm's memory is empty once that grows. */
const NO_EXTERNAL_BUFFERS = 22;

/** One instance of the addon: its functions and the refusals of its files. */
function instantiate(module: WebAssembly.Module, host: SqliteFileHost) {
  const vfs = createVfs(host, memory);
  const napi = createNapiModule({ context: createContext() });
  const { env, emnapi } = napi.imports;
  const api = { ...napi.imports.napi, napi_create_external_buffer: () => NO_EXTERNAL_BUFFERS };
  const instance = new WebAssembly.Instance(module, {
    env: { ...env, ...api, ...emnapi },
    napi: api,
    emnapi,
    wasi_snapshot_preview1: wasi(module, () => new DataView(memory().buffer)) as never,
    vfs: vfs.imports as never,
  });
  function memory(): WebAssembly.Memory {
    return instance.exports.memory as WebAssembly.Memory;
  }
  const { exports } = instance;
  (exports._initialize as () => void)();
  const table = exports.__indirect_function_table as WebAssembly.Table;
  napi.init({ instance, module, memory: memory(), table });
  const native = napi.exports as Native;
  Object.setPrototypeOf(native.Database.prototype, named({}, 'Database.prototype.'));
  return { native, refusal: vfs.refusal };
}

/** What another version's `lib/` may ask of the addon: refused by its name, not `… is not a function`. */
const named = <T extends object>(target: T, of: string): T =>
  new Proxy(target, {
    get(known, key, receiver) {
      if (typeof key === 'symbol' || key in known) return Reflect.get(known, key, receiver);
      throw new NotImplementedError(`better-sqlite3.${of}${key}`);
    },
  });

/**
 * `lib/` hands its `SqliteError` over before each `new Database` while `isInitialized` is false: never true here, so
 * each installed copy, and each program of a realm that runs several, has an instance of its own, as a `.node` file
 * loaded by a process has.
 */
export function betterSqlite3(module: WebAssembly.Module, files: () => SqliteFileHost): object {
  const instances = new WeakMap<object, ReturnType<typeof instantiate>>();
  let current: ReturnType<typeof instantiate>;
  function initialize(SqliteError: object, ...given: unknown[]): void {
    const known = instances.get(SqliteError);
    current = known ?? instantiate(module, files());
    if (known) return;
    current.native.initialize(SqliteError, ...given);
    instances.set(SqliteError, current);
  }
  function Database(...args: unknown[]) {
    const { native, refusal } = current;
    // `lib/` of 11 and 12 calls an older addon: two arguments fewer here, one in `prepare`.
    const older = args.length === 8;
    if (!older && args.length !== 10)
      throw new NotImplementedError(`better-sqlite3.Database(${args.length} arguments)`);
    if (typeof args[8] === 'number' || typeof args[9] === 'number')
      throw new NotImplementedError('better-sqlite3.Database(fd)', 'open the file by its name');
    let database: { prepare: AnyFunction };
    try {
      database = new native.Database(...args, ...(older ? [null, null] : []));
    } catch (error) {
      throw refusal() ?? error;
    }
    if (older) {
      const { prepare } = database;
      database.prepare = (sql, owner, pragma) => prepare.call(database, sql, owner, pragma, false);
    }
    return database;
  }
  const addon = {
    get isInitialized() {
      return false;
    },
    set isInitialized(_) {},
    initialize,
    setErrorConstructor: (SqliteError: object) =>
      initialize(SqliteError, arrayFactory, arrayAppender, rowFactory, recordFactory),
    Database,
  };
  return named(addon, '');
}
