import { NotImplementedError } from '@riftydev/io';

export const SQLITE_DB_METHOD = 'sqlite.db';

export interface SerializedSqliteError {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly errcode?: number;
  readonly errstr?: string;
  readonly notImplementedFeature?: string;
}

export interface SqliteKvSnapshot {
  readonly epoch: number;
  readonly entries: readonly (readonly [string, unknown])[];
}

export type SqliteDbRequest =
  | {
      readonly op: 'open';
      readonly path: string;
      readonly readOnly: boolean;
      readonly enableForeignKeyConstraints: boolean;
    }
  | { readonly op: 'exec'; readonly dbId: number; readonly sql: string }
  | { readonly op: 'prepare'; readonly dbId: number; readonly sql: string }
  | { readonly op: 'close'; readonly dbId: number }
  | {
      readonly op: 'all';
      readonly dbId: number;
      readonly stmtId: number;
      readonly params: readonly unknown[];
      readonly returnArrays: boolean;
      readonly allowBareNamed: boolean;
    }
  | {
      readonly op: 'get';
      readonly dbId: number;
      readonly stmtId: number;
      readonly params: readonly unknown[];
      readonly returnArrays: boolean;
      readonly allowBareNamed: boolean;
      readonly wantSnapshot?: boolean;
    }
  | {
      readonly op: 'run';
      readonly dbId: number;
      readonly stmtId: number;
      readonly params: readonly unknown[];
      readonly allowBareNamed: boolean;
    }
  | {
      readonly op: 'iterOpen';
      readonly dbId: number;
      readonly stmtId: number;
      readonly params: readonly unknown[];
      readonly returnArrays: boolean;
      readonly allowBareNamed: boolean;
    }
  | { readonly op: 'iterNext'; readonly dbId: number; readonly iterId: number }
  | { readonly op: 'iterClose'; readonly dbId: number; readonly iterId: number };

export type SqliteDbReply =
  | {
      readonly ok: true;
      readonly value?: unknown;
      readonly busyTimeout?: number;
      readonly epoch?: number;
      readonly snapshot?: SqliteKvSnapshot;
    }
  | { readonly ok: false; readonly busy?: boolean; readonly error: SerializedSqliteError };

export interface ParsedKvSelect {
  readonly selectExpr: string;
  readonly tableName: string;
  readonly keyCol: string;
}

const KV_SELECT_RE =
  /^\s*SELECT\s+(1|[A-Za-z_][A-Za-z0-9_]*(?:\s*,\s*[A-Za-z_][A-Za-z0-9_]*)*)\s+FROM\s+([A-Za-z_][A-Za-z0-9_]*)\s+WHERE\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\?\s*;?\s*$/i;

const PURE_SELECT_RE = /^\s*SELECT\b/i;
const NONDETERMINISTIC_SQL_RE =
  /\b(random|randomblob|datetime|date|time|julianday|unixepoch|changes|total_changes|last_insert_rowid|sqlite_|current_time|current_date|current_timestamp)\b/i;

export function parseSimpleKvSelect(sql: string): ParsedKvSelect | null {
  const m = KV_SELECT_RE.exec(sql);
  if (!m) return null;
  const selectExpr = m[1]!.replace(/\s+/g, ' ').trim();
  const tableName = m[2]!;
  const keyCol = m[3]!;
  if (tableName.toLowerCase().startsWith('sqlite_')) return null;
  return { selectExpr, tableName, keyCol };
}

export function isCacheableSelectSql(sql: string): boolean {
  return PURE_SELECT_RE.test(sql) && !NONDETERMINISTIC_SQL_RE.test(sql);
}

export function serializeSqliteError(error: unknown): {
  busy: boolean;
  error: SerializedSqliteError;
} {
  if (error instanceof NotImplementedError) {
    return {
      busy: false,
      error: {
        name: 'NotImplementedError',
        message: error.message,
        notImplementedFeature: error.feature,
      },
    };
  }
  if (error instanceof Error) {
    const e = error as Error & { code?: unknown; errcode?: unknown; errstr?: unknown };
    const errcode = typeof e.errcode === 'number' ? e.errcode : undefined;
    const busy = errcode !== undefined && (errcode & 255) === 5;
    return {
      busy,
      error: {
        name: error.name,
        message: error.message,
        ...(typeof e.code === 'string' ? { code: e.code } : {}),
        ...(errcode !== undefined ? { errcode } : {}),
        ...(typeof e.errstr === 'string' ? { errstr: e.errstr } : {}),
      },
    };
  }
  return {
    busy: false,
    error: { name: 'Error', message: String(error) },
  };
}

export function restoreSqliteError(shape: SerializedSqliteError): Error {
  if (shape.name === 'NotImplementedError' && shape.notImplementedFeature) {
    return new NotImplementedError(shape.notImplementedFeature, shape.message);
  }
  const Ctor =
    shape.name === 'TypeError' ? TypeError : shape.name === 'RangeError' ? RangeError : Error;
  const err = new Ctor(shape.message) as Error & {
    code?: string;
    errcode?: number;
    errstr?: string;
  };
  if (shape.name !== 'Error' && shape.name !== 'TypeError' && shape.name !== 'RangeError') {
    err.name = shape.name;
  }
  if (shape.code !== undefined) err.code = shape.code;
  if (shape.errcode !== undefined) err.errcode = shape.errcode;
  if (shape.errstr !== undefined) err.errstr = shape.errstr;
  return err;
}
