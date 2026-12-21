/**
 * `node:sqlite` as a builtin group for the shared `@riftydev/io` registry (ADR-0035 /
 * ADR-0065 D3).
 *
 * Like `net/builtins.ts`, it lives here rather than in runtime-js so the top-down
 * layering rule holds (runtime-* must not depend on net), and the heavy sql.js WASM
 * engine is NOT pulled into every load — only realms that list the group. This is the
 * harness-local-registration choice ratified provisionally in Q-2026-05-31-302
 * (Option A), mirroring the `net`/`https` registration precedent.
 *
 * The factory exposes only the `DatabaseSync` class. Engine bring-up is LAZY:
 * on first `require('node:sqlite')` the factory self-initializes via the
 * host-installed `setSqliteEngineSyncProvider` seam (sync wasm bring-up, paid
 * once at first require — no preset flag, no ahead-of-time await). No provider
 * + not ready → require still succeeds and the first `DatabaseSync`
 * construction throws the loud "engine not initialized" error naming the seam
 * (ADR-0065 D4). Registration itself stays synchronous and engine-free.
 *
 * Registry caching caveat: the namespace is cached after the first successful
 * factory run, so a provider installed AFTER a no-provider require will not
 * retrigger the factory — hosts install the provider at boot. A THROWING
 * factory (provider/bytes failure) is not cached; the next require retries.
 */
// TODO(backlog: net/sqlite-registration-path) — exact node:sqlite builtin registration module path
import type { BuiltinGroup } from '@riftydev/io';
import { DatabaseSync } from './database-sync.ts';
import { ensureSqliteEngineFromProvider, getSqliteRemoteDatabaseHost } from './engine.ts';

export const sqliteBuiltins: BuiltinGroup = {
  builtins: {
    sqlite: () => {
      // When file-backed databases are served by the owner's single SQLite engine,
      // defer local WASM bring-up until a realm actually opens a local (:memory:) DB.
      if (getSqliteRemoteDatabaseHost() === undefined) {
        ensureSqliteEngineFromProvider();
      }
      return { DatabaseSync };
    },
  },
};
