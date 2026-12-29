/** The addon of `better-sqlite3` (ADR-0743) as its `lib/` calls it, under the few names of `DatabaseSync` a row needs. */
import { loadBuiltin, registerBuiltins } from '@riftydev/io';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';

type Row = Record<string, unknown>;
interface Statement {
  run(...values: unknown[]): unknown;
  get(...values: unknown[]): Row | undefined;
  all(...values: unknown[]): Row[];
}
interface Native {
  exec(sql: string): void;
  prepare(sql: string, owner: object, pragma: boolean): Statement;
  close(): void;
}
interface Addon {
  setErrorConstructor(SqliteError: unknown): void;
  Database: new (...args: unknown[]) => Native;
}
export class SqliteError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

export class BetterDatabase {
  readonly #native: Native;
  constructor(path: string, timeout = 5000) {
    registerBuiltins([baseBuiltins]);
    const addon = loadBuiltin('rifty:better-sqlite3') as unknown as Addon;
    addon.setErrorConstructor(SqliteError);
    this.#native = new addon.Database(path, path, false, false, false, timeout, null, null);
  }
  exec(sql: string): void {
    this.#native.exec(sql);
  }
  prepare(sql: string): Statement {
    return this.#native.prepare(sql, this, false);
  }
  close(): void {
    this.#native.close();
  }
}
