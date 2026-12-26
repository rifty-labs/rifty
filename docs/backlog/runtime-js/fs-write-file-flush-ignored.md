---
area: runtime-js
status: draft
title: `writeFile` and `appendFile` with `flush` answer before the bytes are durable
created: 2026-12-25
why: the option is checked and then dropped, so on an OPFS store the call reports success for bytes a killed tab loses
sources: [ADR-0576, ADR-0643, ADR-0682]
code: [packages/runtime-js/src/builtins/fs-arguments.ts, packages/runtime-js/src/builtins/fs.ts, packages/runtime-wasi/src/syscalls/fd.ts]
---

## Context

Node v24.16.0 calls `fsync` on the file before it answers `writeFile`, `writeFileSync`, `appendFile`,
`appendFileSync` and `fs.promises.writeFile`/`appendFile` with `{ flush: true }` (counted over a patched
`fs.fsync`/`fs.fsyncSync` for the first four, `strace -e trace=fsync` for `fs.promises.writeFile`; a call given a
`FileHandle` ignores the option there too). rifty validates the option (`fs-arguments.ts`) and never asks the
store: 0 `syncFile` calls for `fs.writeFile`, `fs.promises.writeFile` and `fs.promises.appendFile` on main
f878b6c0a0. `createWriteStream({ flush: true })` does call `fs.fsync`, as Node.

WASI answers `fd_sync` and `fd_datasync` with success and no question to the store either (`fd.ts`), on OPFS too.

Since ADR-0682 (2026-12-26) a persisted OPFS store (replica layout) with nothing unsaved answers
`syncFile` in the call; after a failed save it waits for the drain before it, `EIO` for that save of the
file or a directory above it. So asking it costs nothing there while healthy, and what dropping the
option and WASI's unasked success lose is the call's lift of an install hold, and after a failure the
wait and its `EIO` (the bytes' durability is the spaced batch's either way; the paths a failed batch of
synced writes lost go again with the next).

## Question

On the replica the option and `fd_sync` can ask the store (an immediate answer while healthy; after a
failure the wait, `EIO` reported). On the
`files` layout the sync forms in the realm that owns the store cannot wait (`fs.fsyncSync` is a named
refusal there): does `writeFileSync(path, data, { flush: true })` refuse as `fsyncSync` does, before or
after the write? The same for `fd_sync`, a sync call in that realm.
