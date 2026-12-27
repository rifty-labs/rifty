/**
 * `node:sqlite` `DatabaseSync`-compatible facade over the sql.js WASM engine
 * (ADR-0065). Synchronous surface opencode's boot path constructs at Effect
 * layer-build time (Spike C): construct, `exec` for migration DDL + PRAGMAs,
 * `close`.
 *
 * This surface is fully synchronous; the engine must be up first — via awaited
 * `initSqliteEngine()`, `initSqliteEngineSync(bytes)`, or the lazy
 * provider-driven bring-up in the builtin factory (see {@link ./engine.ts}).
 * Otherwise the constructor's `getSqliteEngine()` throws "engine not
 * initialized" (no silent stub).
 *
 * Scope: constructor, `open`, `exec`, `close`, `prepare`, `location`, `function`, `aggregate`
 * (`custom-functions.ts`). Node's other methods are present and throw by name: better-auth tells
 * `node:sqlite` from better-sqlite3 by `createSession` (`docs/backlog/net/sqlite-unwired-members.md`).
 */
import { NotImplementedError, bytesToString } from '@riftydev/io';
import { isNodeUrl } from '@riftydev/io/internal';
import type { Database } from 'sql.js';
import type { CustomFunctions } from './custom-functions.ts';
import { customFunctions, hasSqliteFiles, openSqliteDatabase } from './engine.ts';
import { StatementSync } from './statement-sync.ts';

/**
 * Options accepted by Node's `DatabaseSync` constructor. Only the members
 * opencode's boot path passes carry behaviour; the rest are accepted (so the
 * constructor does not reject a real opencode call) but inert in the first cut.
 *
 * - `open` (default `true`): open immediately. `open: false` defers opening;
 *   `exec` before {@link DatabaseSync.open} throws the Node-shaped
 *   `database is not open` error.
 * - `enableForeignKeyConstraints` (default `true` in Node): issues
 *   `PRAGMA foreign_keys = ON|OFF` on open. sql.js honours it.
 * - `timeout`: SQLite busy timeout in milliseconds for files.
 * - `readOnly`: file must exist and SQLite refuses writes.
 * - `allowExtension` / `enableDoubleQuotedStringLiterals`: inert (see `docs/backlog/net/sqlite-options-and-dqs.md`). DQS cannot be toggled at
 *   runtime in the prebuilt sql.js WASM, so it is a documented no-op.
 */
export interface DatabaseSyncOptions {
  readonly open?: boolean;
  readonly enableForeignKeyConstraints?: boolean;
  readonly readOnly?: boolean;
  readonly allowExtension?: boolean;
  readonly enableDoubleQuotedStringLiterals?: boolean;
  readonly timeout?: number;
}

/**
 * Build the Node-shaped "database is not open" error. Node throws a plain
 * `Error` with `.code === 'ERR_INVALID_STATE'` and message `database is not open`
 * for `exec`/`close`/etc. on a not-open handle; mirrored so consumers branching
 * on `err.code` behave identically.
 */
function notOpenError(): Error {
  const err = new Error('database is not open') as Error & { code: string };
  err.code = 'ERR_INVALID_STATE';
  return err;
}

export class DatabaseSync {
  readonly #timeout: number;
  readonly #readOnly: boolean;
  readonly #filename: string;

  readonly #enableForeignKeyConstraints: boolean;

  /** Live sql.js database, or `undefined` when not open (closed / `open:false`). */
  #db: Database | undefined;
  #functions: CustomFunctions | undefined;

  /**
   * @param filename - Guest database path or `:memory:`.
   * @param options - See {@link DatabaseSyncOptions}. Defaults match Node:
   *   `open: true`, `enableForeignKeyConstraints: true`.
   * @throws {Error} If the sql.js engine has not been brought up (no awaited
   *   `initSqliteEngine()`, no sync bring-up, no provider seam). Synchronous
   *   half of the engine-bridge (ADR-0065 D1).
   */
  constructor(filename: string | URL | Uint8Array, options?: DatabaseSyncOptions) {
    if (isNodeUrl(filename) && filename.protocol !== 'file:')
      throw Object.assign(new TypeError('The URL must be of scheme file:'), {
        code: 'ERR_INVALID_URL_SCHEME',
      });
    if (options?.readOnly !== undefined && typeof options.readOnly !== 'boolean')
      throw Object.assign(new TypeError('The "options.readOnly" argument must be a boolean.'), {
        code: 'ERR_INVALID_ARG_TYPE',
      });
    this.#readOnly = options?.readOnly ?? false;
    this.#filename = isNodeUrl(filename)
      ? filename.href
      : filename instanceof Uint8Array
        ? bytesToString(filename, 'utf8')
        : filename;
    this.#timeout = options?.timeout === undefined ? 0 : options.timeout;
    this.#enableForeignKeyConstraints = options?.enableForeignKeyConstraints ?? true;
    if (options?.open ?? true) {
      this.open();
    }
  }

  /**
   * Open the database: construct the sql.js db and apply the
   * `PRAGMA foreign_keys` setting from the constructor options.
   *
   * Calling on an already-open database throws the Node-shaped
   * `ERR_INVALID_STATE` (`database is already open`).
   */
  open(): void {
    if (this.#db !== undefined) {
      const err = new Error('database is already open') as Error & { code: string };
      err.code = 'ERR_INVALID_STATE';
      throw err;
    }
    this.#db = openSqliteDatabase(this.#filename, this.#timeout, this.#readOnly);
    this.#db.run(`PRAGMA foreign_keys = ${this.#enableForeignKeyConstraints ? 'ON' : 'OFF'};`);
  }

  /**
   * Execute one or more SQL statements, ignoring returned rows. Mirrors Node's
   * `DatabaseSync.prototype.exec`: accepts a string with MULTIPLE `;`-separated
   * statements (the migration path issues `CREATE TABLE` + `INSERT` in one call)
   * and returns `undefined`.
   *
   * PRAGMAs run through sql.js as-is; in-memory makes WAL moot, but the statement
   * still succeeds (does not throw), which is all the boot path needs (ADR-0065 D3).
   *
   * @param sql - One or more `;`-separated SQL statements.
   * @throws {Error} `ERR_INVALID_STATE` ("database is not open") if closed or
   *   constructed with `open: false` and not yet opened.
   */
  exec(sql: string): undefined {
    if (this.#db === undefined) throw notOpenError();
    this.#db.run(sql);
    return undefined;
  }

  /**
   * Close the database and free its memory. Node throws `ERR_INVALID_STATE`
   * ("database is not open") on a double-close, so this does too (it does NOT
   * silently no-op a second close).
   *
   * @throws {Error} `ERR_INVALID_STATE` if already closed / not open.
   */
  close(): void {
    if (this.#db === undefined) throw notOpenError();
    this.#db.close();
    this.#db = undefined;
    this.#functions = undefined;
  }

  /** The path of the database file, `null` for a memory one. */
  location(dbName = 'main'): string | null {
    if (this.#db === undefined) throw notOpenError();
    if (typeof dbName !== 'string')
      throw Object.assign(new TypeError('The "dbName" argument must be a string.'), {
        code: 'ERR_INVALID_ARG_TYPE',
      });
    if (!hasSqliteFiles()) return null;
    const databases = this.#db.exec('PRAGMA database_list')[0]?.values ?? [];
    const wanted = dbName.toLowerCase();
    const file = databases.find(([, name]) => `${name}`.toLowerCase() === wanted)?.[2];
    return typeof file === 'string' && file !== '' ? file : null;
  }

  /** `(name[, options], function)`: Node tells the two forms apart by the argument count. */
  function(...args: unknown[]): void {
    if (this.#db === undefined) throw notOpenError();
    this.#functions ??= customFunctions(this.#db);
    this.#functions.define(args);
  }

  aggregate(name: string, options: Readonly<Record<string, unknown>>): void {
    if (this.#db === undefined) throw notOpenError();
    this.#functions ??= customFunctions(this.#db);
    this.#functions.aggregate(name, options);
  }

  /**
   * Prepare a statement and return a {@link StatementSync} bound to it. Mirrors
   * Node's `DatabaseSync.prototype.prepare(sql)`: compiles the SQL once and hands
   * back a reusable statement whose `all`/`get`/`run` accept positional params.
   * Entry point the effect-drizzle session calls on every query
   * (`native.prepare(q).all(...params)`).
   *
   * @param sql - A single SQL statement, optionally with `?` placeholders.
   * @returns A {@link StatementSync} wrapping the compiled sql.js statement.
   * @throws {Error} `ERR_INVALID_STATE` ("database is not open") if closed or
   *   constructed with `open: false` and not yet opened.
   */
  prepare(sql: string): StatementSync {
    if (this.#db === undefined) throw notOpenError();
    return new StatementSync(this.#db, this.#db.prepare(sql));
  }
}

for (const name of [
  'createTagStore',
  'createSession',
  'applyChangeset',
  'enableLoadExtension',
  'enableDefensive',
  'loadExtension',
  'serialize',
  'deserialize',
  'setAuthorizer',
]) {
  // TODO(backlog: net/sqlite-unwired-members)
  const loud = {
    [name](): never {
      throw new NotImplementedError(`sqlite.DatabaseSync.${name}`);
    },
  };
  Object.defineProperty(DatabaseSync.prototype, name, {
    value: loud[name],
    configurable: true,
    writable: true,
  });
}
