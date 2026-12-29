# ADR 0743: better-sqlite3's own C++ as wasm over rifty's files

Status: Proposed
Date: 2026-12

> TL;DR: `better-sqlite3` 11, 12 and 13 keep their JavaScript as installed; in place of `better_sqlite3.node` they get the native part of 13, compiled to wasm unchanged, over the SQLite file host of ADR-0615.

## Context

`better-sqlite3` is a native addon under Drizzle, Knex, Strapi, uptime-kuma and Prisma's SQLite adapter. Its
`lib/` has the argument checks, `transaction`, `pragma` and the texts; the addon has `Database`, `Statement`,
`StatementIterator` and `Backup`.

`node:sqlite` here is sql.js's glue. It lacks what `lib/` calls: bigint reads, `columns()` with table and type,
extended error codes, `table`, `serialize`, `backup`, `unsafeMode`, an aggregate's `inverse`. A layer over it
needs a new SQLite build and the addon's rules written again.

13 is written against Node-API (4111 lines of C++), 11 and 12 against V8.

## Decision

1. Compile `src/better_sqlite3.cpp` and `deps/sqlite3/sqlite3.c` of the pinned 13 unedited, with their defines but
   for `SQLITE_THREADSAFE=0`, `SQLITE_OS_OTHER`, `SQLITE_TEMP_STORE=3` and no native extensions, by the pinned
   wasi-sdk, over `emnapi` (MIT) for Node-API. One file, its JavaScript in the wasm's `rifty:lib` section, read at
   the first `require` (ADR-0640).
2. The resolver answers `better_sqlite3.node` of a package named `better-sqlite3` where the file is not there, as
   ADR-0730 for `@parcel/watcher`. A binary that is there is Node's: refused as any addon.
3. What a `lib/` asks of the addon decides, not a version. 13 calls `initialize`; 11 and 12 `setErrorConstructor`,
   with two arguments fewer for `Database` and one for `prepare`: a bridge adds them. A member the addon has not
   got, or another number of arguments, is `NotImplementedError('better-sqlite3.<member>')`.
4. `isInitialized` stays false, so `lib/` hands over its `SqliteError` before each database: one wasm instance for
   each. Two installed copies, or two programs of a no-COI owner's realm, share nothing, as two `.node` files.
5. Files go through the host of ADR-0615, one lock table at the owner. SQLite's VFS is C with imports, so no
   function is put into the wasm's table by hand. Without isolation the same handler serves a child by its
   synchronous call (ADR-0539) and a program of the owner's realm in place: no lock table in memory of one process,
   no refusal between processes. A call names its process, whose end releases its locks.
6. rifty's `npm install` does not run the `install` script of `better-sqlite3` 11 and 12: it downloads or builds the
   Linux binary.
7. `node:sqlite` stays on sql.js (backlog `net/sqlite-on-better-sqlite3-build`).

## Refused by name

- `loadExtension`: a `SqliteError`, as the addon tells a failed load.
- WAL: without shared memory SQLite answers `journal_mode = WAL` with `delete`. A file that is in WAL already is
  refused at open and told what to run in Node (`PRAGMA journal_mode = DELETE`).
- A file descriptor in place of a name (13).

## Evidence

- In Node 24.16.0, `lib/` of 13.2.0, 12.11.1 and 11.10.0 over the wasm against their Linux builds: 38 calls in memory
  and 19 on files, the same output but for `loadExtension`.
- Their own test suites over the wasm and the production lock table (`packages/workbench/tests/better-sqlite3-suite.test.ts`):
  13.2.0 passes 319 of 363, 12.11.1 and 11.10.0 295 of 305. What fails is listed by name: WAL (8), an extension (2), a
  file descriptor (34, of 13 alone). A failure outside the list is red. The suites found three faults of the first build: a buffer of
  `serialize` that emptied as the wasm's memory grew, an aborted backup's file left there, emnapi ending itself at
  the program's `beforeExit`.
- The tab cut after each file operation of a transaction, and the disk refusing each batch: the database reopens
  whole, as `node:sqlite` (`packages/workbench/src/glue/sqlite-replica-*.fault.test.ts`).
- Chromium: `tests/browser-unit/better-sqlite3.spec.ts`, `tests/no-coi/no-coi-better-sqlite3.spec.ts`.

## Consequences

- (+) The authors' own argument checks, errors and SQLite options; an update is a new pin.
- (−) 1.9 MB of wasm, 0.67 MB gzip at `-O2`, beside sql.js's; read by programs that ask for it alone.
- (−) 11 and 12 run on the native part of 13. Its differences from theirs are not listed by the authors; their
  own suites are the check.
- (−) A program that exits inside a transaction leaves its `-journal` file, which the next open rolls back; Node's
  addon closes the database at exit and removes it.
- (−) A second SQLite in the realm: a file open in both goes by the same lock table.
