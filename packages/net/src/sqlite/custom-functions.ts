/**
 * `DatabaseSync.prototype.function` and `aggregate` (Node v24.16.0 `src/node_sqlite.cc`) over the
 * engine's C API: sql.js's own `create_function` takes no flags, reads no 64-bit integer and turns
 * a guest's exception into text.
 */
import { NotImplementedError } from '@riftydev/io';
import type { Database, SqlJsStatic } from 'sql.js';

interface Api extends SqlJsStatic {
  addFunction(fn: (...args: number[]) => void, signature: string): number;
  removeFunction(slot: number): void;
  stringToNewUTF8(text: string): number;
  _malloc(size: number): number;
  _free(pointer: number): void;
  _sqlite3_create_function_v2(
    db: number,
    name: number,
    argc: number,
    flags: number,
    data: number,
    call: number,
    step: number,
    final: number,
    destroy: number,
  ): number;
  _sqlite3_aggregate_context(context: number, size: number): number;
  _sqlite3_value_type(value: number): number;
  _sqlite3_value_double(value: number): number;
  _sqlite3_value_text(value: number): number;
  _sqlite3_value_blob(value: number): number;
  _sqlite3_value_bytes(value: number): number;
  _sqlite3_result_null(context: number): void;
  _sqlite3_result_double(context: number, value: number): void;
  _sqlite3_result_int64(context: number, value: bigint): void;
  _sqlite3_result_text(context: number, text: number, length: number, destroy: number): void;
  _sqlite3_result_blob(context: number, blob: number, length: number, destroy: number): void;
  _sqlite3_result_error(context: number, text: number, length: number): void;
}
/** The members of sql.js's `Database` it types as private. */
interface Connection {
  readonly db: number;
  handleError(rc: number): unknown;
}
type GuestFunction = (...args: unknown[]) => unknown;
type SqlFunction = (context: number, argc: number, argv: number) => void;

const UTF8 = 1;
const DETERMINISTIC = 0x800;
const DIRECTONLY = 0x80000;
const TRANSIENT = -1;
const INTEGER = 1;
const FLOAT = 2;
const TEXT = 3;
const BLOB = 4;

const argumentType = (name: string, expected: string): TypeError =>
  Object.assign(new TypeError(`The "${name}" argument must be ${expected}.`), {
    code: 'ERR_INVALID_ARG_TYPE',
  });
const booleanOption = (options: object, name: string): boolean => {
  const value = (options as Record<string, unknown>)[name];
  if (value !== undefined && typeof value !== 'boolean')
    throw argumentType(`options.${name}`, 'a boolean');
  return value ?? false;
};

/** One connection's SQL functions written in JavaScript. */
export class CustomFunctions {
  readonly #sql: Api;
  readonly #memory: WebAssembly.Memory;
  readonly #db: Connection;
  /** What a guest function threw: SQLite unwinds first, then the caller gets it. */
  #thrown: { readonly error: unknown } | undefined;

  constructor(engine: SqlJsStatic, memory: WebAssembly.Memory, database: Database) {
    this.#sql = engine as Api;
    this.#memory = memory;
    const db = database as unknown as Connection;
    this.#db = db;
    const handleError = db.handleError;
    db.handleError = (rc) => {
      const thrown = this.#thrown;
      this.#thrown = undefined;
      if (thrown !== undefined && rc) throw thrown.error;
      return handleError.call(db, rc);
    };
  }

  /** `DatabaseSync.prototype.function(name[, options], function)`. */
  define(args: readonly unknown[]): void {
    const name = args[0];
    if (typeof name !== 'string') throw argumentType('name', 'a string');
    const options = args.length < 3 ? {} : args[1];
    if ((typeof options !== 'object' && typeof options !== 'function') || options === null)
      throw argumentType('options', 'an object');
    const bigints = booleanOption(options, 'useBigIntArguments');
    const varargs = booleanOption(options, 'varargs');
    const deterministic = booleanOption(options, 'deterministic');
    const directOnly = booleanOption(options, 'directOnly');
    const fn = args[args.length < 3 ? 1 : 2] as GuestFunction;
    if (typeof fn !== 'function') throw argumentType('function', 'a function');
    this.#register(
      name,
      varargs ? -1 : fn.length,
      (deterministic ? DETERMINISTIC : 0) | (directOnly ? DIRECTONLY : 0),
      (context, argc, argv) =>
        this.#guard(context, () =>
          this.#result(context, Reflect.apply(fn, undefined, this.#arguments(argc, argv, bigints))),
        ),
    );
  }

  /** `DatabaseSync.prototype.aggregate(name, options)`. */
  aggregate(name: unknown, options: Readonly<Record<string, unknown>>): void {
    const { start, step, result } = options;
    if (start === undefined) throw argumentType('options.start', 'a function or a primitive value');
    if (typeof step !== 'function') throw argumentType('options.step', 'a function');
    const bigints = booleanOption(options, 'useBigIntArguments');
    const varargs = booleanOption(options, 'varargs');
    const directOnly = booleanOption(options, 'directOnly');
    const { inverse } = options;
    if (inverse !== undefined) {
      if (typeof inverse !== 'function') throw argumentType('options.inverse', 'a function');
      throw new NotImplementedError(
        'sqlite.DatabaseSync.aggregate.inverse',
        'the sql.js WASM does not export sqlite3_create_window_function',
      );
    }
    /** The running value of each aggregate under way, by its SQLite context's own memory. */
    const running = new Map<number, unknown>();
    const enter = (context: number): number => {
      const key = this.#sql._sqlite3_aggregate_context(context, 1);
      if (!running.has(key))
        running.set(key, typeof start === 'function' ? Reflect.apply(start, null, []) : start);
      return key;
    };
    this.#register(
      `${name}`,
      varargs ? -1 : Math.max(step.length - 1, 0),
      directOnly ? DIRECTONLY : 0,
      (context, argc, argv) =>
        this.#guard(context, () => {
          const key = enter(context);
          const values = this.#arguments(argc, argv, bigints);
          running.set(key, Reflect.apply(step, undefined, [running.get(key), ...values]));
        }),
      (context) =>
        this.#guard(context, () => {
          const key = enter(context);
          const value = running.get(key);
          running.delete(key);
          this.#result(
            context,
            typeof result === 'function' ? Reflect.apply(result, null, [value]) : value,
          );
        }),
    );
  }

  /** `call` alone is a scalar function; with `final` it is an aggregate's step. */
  #register(
    name: string,
    argc: number,
    flags: number,
    call: SqlFunction,
    final?: (context: number) => void,
  ): void {
    const sql = this.#sql;
    const slots = [sql.addFunction(call, 'viii')];
    if (final) slots.push(sql.addFunction(final, 'vi'));
    const [first = 0, second = 0] = slots;
    // SQLite calls it when the name is defined again, at close, and when it refuses the definition.
    const destroy = sql.addFunction(() => {
      for (const slot of [...slots, destroy]) sql.removeFunction(slot);
    }, 'vi');
    const text = sql.stringToNewUTF8(name);
    const rc = sql._sqlite3_create_function_v2(
      this.#db.db,
      text,
      argc,
      UTF8 | flags,
      0,
      final ? 0 : first,
      final ? first : 0,
      second,
      destroy,
    );
    sql._free(text);
    if (rc) this.#db.handleError(rc);
  }

  /** Runs guest code under SQLite: an exception waits until SQLite has returned. */
  #guard(context: number, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.#thrown = { error }; // Node keeps the last
      this.#sql._sqlite3_result_error(context, 0, 0);
    }
  }

  #bytes(pointer: number, length: number): Uint8Array<ArrayBuffer> {
    return new Uint8Array(this.#memory.buffer, pointer, length).slice() as Uint8Array<ArrayBuffer>;
  }

  #text(value: number): string {
    const pointer = this.#sql._sqlite3_value_text(value);
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(
      this.#bytes(pointer, this.#sql._sqlite3_value_bytes(value)),
    );
  }

  #arguments(argc: number, argv: number, bigints: boolean): unknown[] {
    const pointers = new Uint32Array(this.#memory.buffer, argv, argc).slice();
    return Array.from(pointers, (value) => {
      const sql = this.#sql;
      switch (sql._sqlite3_value_type(value)) {
        case INTEGER: {
          if (bigints) return BigInt(this.#text(value));
          const number = sql._sqlite3_value_double(value);
          if (Number.isSafeInteger(number)) return number;
          throw Object.assign(
            new RangeError(
              `Value is too large to be represented as a JavaScript number: ${this.#text(value)}`,
            ),
            { code: 'ERR_OUT_OF_RANGE' },
          );
        }
        case FLOAT:
          return sql._sqlite3_value_double(value);
        case TEXT:
          return this.#text(value);
        case BLOB: {
          const pointer = sql._sqlite3_value_blob(value);
          return this.#bytes(pointer, sql._sqlite3_value_bytes(value));
        }
        default:
          return null;
      }
    });
  }

  /** Copies `bytes` into the engine for one call of `use`. */
  #lend(bytes: Uint8Array, use: (pointer: number, length: number) => void): void {
    const pointer = this.#sql._malloc(bytes.length + 1);
    new Uint8Array(this.#memory.buffer).set(bytes, pointer);
    use(pointer, bytes.length);
    this.#sql._free(pointer);
  }

  #result(context: number, value: unknown): void {
    const sql = this.#sql;
    const refuse = (message: string): void =>
      this.#lend(new TextEncoder().encode(message), (pointer, length) =>
        sql._sqlite3_result_error(context, pointer, length),
      );
    if (value === null || value === undefined) sql._sqlite3_result_null(context);
    else if (typeof value === 'number') sql._sqlite3_result_double(context, value);
    else if (typeof value === 'string')
      this.#lend(new TextEncoder().encode(value), (pointer, length) =>
        sql._sqlite3_result_text(context, pointer, length, TRANSIENT),
      );
    else if (ArrayBuffer.isView(value))
      this.#lend(
        new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
        (pointer, length) => sql._sqlite3_result_blob(context, pointer, length, TRANSIENT),
      );
    else if (typeof value === 'bigint') {
      if (BigInt.asIntN(64, value) === value) sql._sqlite3_result_int64(context, value);
      else refuse('BigInt value is too large for SQLite');
    } else if (value instanceof Promise)
      refuse('Asynchronous user-defined functions are not supported');
    else refuse('Returned JavaScript value cannot be converted to a SQLite value');
  }
}
