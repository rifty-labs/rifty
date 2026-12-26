---
area: kernel
status: draft
title: A sync-RPC error reply larger than the ring is dropped and the program waits forever
created: 2026-12-26
why: An fs call whose error does not fit the 1 MiB ring gets no answer; the guest blocks with no timeout where Node throws at once.
sources: [docs/process/rules/fault-classes.md, docs/backlog/runtime-js/readdir-of-large-directory-over-ring.md, docs/backlog/vfs/file-names-over-name-max-accepted.md]
code: [packages/kernel/src/ipc/sync-dispatch.ts, packages/kernel/src/ipc/sab-ring.ts, packages/kernel/src/worker-entry.ts]
---

## Context

This is main `3a3ec1b70c`.

The failure model says otherwise. In `fault-classes.md` §Boundary failure models, the SAB ring row reads: «oversize reply degrades to an in-band error reply». ADR-0331 and ADR-0576 say the same. For an oversized *error* reply that does not hold.

When a handler throws, `SyncRpcDispatcher.writeError` (`sync-dispatch.ts:326`) encodes `errorToShape(err)` as JSON. A `VfsError`'s `message` (`ENOENT: <path>`) and `path` each carry the whole path. A path of more than about 512 KiB therefore makes an error reply larger than the default 1 MiB ring (`DEFAULT_PAYLOAD_CAPACITY`, `sab-ring.ts:61`). The request that carries the path still fits.

`writeReply` then throws, and `writeError` only logs it: `SyncRpcDispatcher: reply for 'fs.stat' DROPPED — RingPayloadTooLargeError …` (`:338`). No reply is ever written. The guest's client in a kernel Worker has no default timeout (`worker-entry.ts:234` `new SyncRpcClient(ring)`; `waitReply()` waits for `+Infinity`, `sab-ring.ts:287`), so the program never returns from the call.

Probe, 2026-12-26, Node v24.16.0. It was an ad-hoc vitest, not committed (Node's column: a plain `node -e`):
- the owner ran a real `SyncRpcDispatcher` with `installOwnerSyncRuntimeHandlers` over a `MemoryFsSync` authority;
- the guest was a `worker_threads` Worker running rifty's `fs` over `SyncRpcClient` / `installRemoteSyncFs` on a 1 MiB `createSabRing`;
- the program called `statSync('/w/' + 'a'.repeat(n))`.

| `n` | rifty | Node `fs.statSync('/tmp/' + 'a'.repeat(n))` |
|---|---|---|
| 1 000 | `ENOENT … stat` after 2 ms | `ENAMETOOLONG` |
| 400 000 | `ENOENT … stat` after 8 ms | `ENAMETOOLONG` |
| 600 000 | no answer in 15 s; owner logs the drop (payload 1 200 094 B) | `ENAMETOOLONG` |
| 1 100 000 | `ERINGPAYLOAD` at once (the request does not fit) | `ENAMETOOLONG` |

How a program reaches it: the call is ordinary (`statSync`), but the path is not. It must be roughly 0.5–1 MiB and miss on the owner. Node refuses a path long before that with `ENAMETOOLONG`: one name over 255 bytes, or about 4 KiB in total (`/tmp/a/a/…`: 4 000 bytes `ENOENT`, 5 000 `ENAMETOOLONG`). So no program that works under Node depends on such a path; one that builds a path by mistake (a loop, a join of a large string) hangs where Node throws.

Below the window rifty answers `ENOENT` where Node says `ENAMETOOLONG`. `vfs/file-names-over-name-max-accepted` covers creating such names, not this lookup or a whole path over PATH_MAX. Above the window rifty throws `ERINGPAYLOAD` loudly.

The Workbench guest was not run in a browser. Its namespace layer (`ProjectTerminalFsSync`) answers `ENOENT` itself for a path outside its mounts (`project-terminal-namespace.ts:182`). Only a path inside a mount reaches the ring, as the owner's path with its prefix, so the window shifts by that prefix. The client is the same. Errors made larger by anything other than the path were not searched for beyond the fs handlers.

Dedup:
- `fault-classes.md`, ADR-0331, ADR-0576: the model this contradicts.
- `runtime-js/readdir-of-large-directory-over-ring`: a too-large *value* reply, whose error reply fits and throws.
- `vfs/file-names-over-name-max-accepted`: no `ENAMETOOLONG` on create.
- No item, trap or declined concept names a dropped error reply.

## Question

Should a dropped error reply be replaced by an error that fits, or should the call be refused before dispatch (`ENAMETOOLONG`, as Node does)? And is there any other reply that can be dropped this way?
