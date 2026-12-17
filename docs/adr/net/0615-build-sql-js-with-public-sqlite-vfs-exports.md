# ADR 0615: Build sql.js with public SQLite VFS exports

Status: Accepted (supersedes ADR-0065 D2)
Date: 2026-12-17

## Decision

Keep sql.js for both memory and files. Ship its SQLite build with public C
exports for VFS registration, named open, result codes and memory access.
This build alone leaves `DatabaseSync` path behavior unchanged
(backlog `net/sqlite-opfs-persistence`).

With a file host the guest VFS replaces Emscripten's as the default and only
one, under Node's name `unix`. SQLite then parses every URI and `ATTACH`
itself, and no spelling reaches a private filesystem.

Guest paths must share one file with `node:fs`, other Workers and later
commands. Use SQLite's pager and rollback journal over the guest filesystem,
with one lock table at the file owner. Export on close loses concurrent
updates. Direct OPFS storage would bypass the guest namespace. Without
shared-memory methods SQLite itself answers a WAL request with `delete`.
Existing WAL databases need refusal at open.

The official SQLite wasm 3.55.0-build1 loader still awaited after synchronous
instantiation in Chromium 148. Switching would also remove FTS3 and sql.js
extension functions. Our probe used a private handle offset because npm
sql.js lacks VFS exports. Shipping that offset would couple file integrity to
SQLite internals.

## Build and cost

- Keep npm sql.js 1.14.1 glue unchanged. SHA-256 pins in
  `tools/publishing/sqlite-wasm.json`. SQLite 3.49.1, upstream flags and
  extension functions. Emscripten 4.0.5 matches the shipped Clang 21 family.
  The reference rebuild differs from npm (including libc error strings).
  Pin both. Check the import/export interface, source ID and compile options.
- Link twice. Emscripten's two name maps preserve the loader's short names
  while the wasm export section exposes the new C API under stable names.
  The optimizer and compiler stay off the runtime path.
- Raw wasm 659,730 → 660,071 bytes, gzip -9 322,941 → 322,964. Same lazy
  first-require provider and Workbench asset name. No new JS in the Worker
  graph. `@riftydev/net/sql.wasm` supplies the packed and playground assets.
- On Linux x64 with Node 24, Python 3, make, tar, xz and unzip,
  `pnpm sqlite-wasm:rebuild` rebuilds and compares the committed artifact.
  To update, bump both exact package pins and the source/toolchain hashes,
  inspect reference differences and licenses, run `pnpm sqlite-wasm:generate`,
  refresh the exact asset pin in `esbuild-legacy-retirement.mjs`, rebuild and run
  SQLite parity, VFS binding and lazy host gates. Normal installs need no SDK.
- sql.js, Emscripten and musl MIT, Sun math notices, SQLite public domain, dlmalloc CC0.
  Notices via `tools/publishing/third-party-manifest.json`. No added runtime
  dependency. Reverting the asset and its pin restores stock sql.js before
  guest VFS activation.
