/** Whose files a program's SQLite databases are: the host of ADR-0615, as `@riftydev/net/sqlite/engine` names it. */
export type SqliteFileRequest = { path: string } & (
  | { op: 'open'; create: boolean; exclusive: boolean }
  | { op: 'read'; id: number; offset: number; length: number }
  | { op: 'write'; id: number; offset: number; data: Uint8Array }
  | { op: 'delete' }
  | { op: 'truncate'; id: number; size: number }
  | { op: 'lock' | 'unlock'; id: number; level: number }
  | { op: 'size' | 'sync' | 'reserved' | 'close'; id: number }
);
export type SqliteReply<R> = R extends { op: 'read' } ? Uint8Array : number;

export interface SqliteFileHost {
  sleep(us: number): void;
  canonical(path: string): string;
  control<R extends SqliteFileRequest>(request: R): SqliteReply<R>;
  fs: {
    statSyncOrNull(path: string): { size?: number } | null;
    readFileRangeSync(path: string, position: number, length: number): Uint8Array;
  };
}

let host: (() => SqliteFileHost) | undefined;
/** `files`: asked by each package that opens its first database. */
export const setBetterSqliteFiles = (files: () => SqliteFileHost): void => {
  host = files;
};
export const sqliteFiles = (): SqliteFileHost | undefined => host?.();
