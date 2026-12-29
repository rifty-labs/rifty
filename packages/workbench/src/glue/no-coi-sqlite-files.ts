/**
 * Database files without isolation (ADR-0743): the owner's one table of locks, asked by a child through its
 * synchronous call and by a program of the owner's own realm in place.
 */
import { NotImplementedError } from '@riftydev/io';
import { readKernelSyncApi } from '@riftydev/kernel';
import { getKernelHandlers } from '@riftydev/kernel/internal';
import {
  type SqliteFileHost,
  noCoiCaller,
  noCoiCallerEnded,
  setBetterSqliteFiles,
} from '@riftydev/runtime-js/internal';
import { syncMirror } from '@riftydev/vfs/internal';
import { sqliteHost } from './sqlite-files.ts';
import { installSqliteOwner, sqliteCall, sqliteControl } from './sqlite-owner.ts';

let table: ReturnType<typeof installSqliteOwner>;
/** This process's; the owner's realm has one for each program it runs. */
let files: SqliteFileHost | undefined;
let program = new AbortController();

function ownFiles(detached: AbortSignal): SqliteFileHost {
  return sqliteHost(
    sqliteControl((_, request) => {
      const reply = table(request, { callerPid: 0, detached });
      if (!(reply instanceof Promise)) return reply;
      reply.catch(() => {}); // `fs.fsync`'s to report
      throw new NotImplementedError(
        'fs.fsyncSync',
        "this realm's store becomes durable after an asynchronous drain",
      );
    }),
  );
}

export function installNoCoiSqliteFiles(): void {
  table = installSqliteOwner(getKernelHandlers(), syncMirror, undefined, noCoiCallerEnded);
  setBetterSqliteFiles(() => {
    const api = readKernelSyncApi();
    files ??= api
      ? sqliteHost(sqliteControl(sqliteCall(api), undefined, noCoiCaller()))
      : ownFiles(program.signal);
    return files;
  });
}

/** A program of the owner's realm ended: its files close, as its process would close them. */
export function closeOwnSqliteFiles(): void {
  program.abort();
  program = new AbortController();
  files = undefined;
}
