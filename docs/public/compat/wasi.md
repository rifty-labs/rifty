# Compatibility matrix — WASI preview1

Status of `wasi_snapshot_preview1` import surface in `@riftydev/runtime-wasi`.

Every canonical preview1 syscall is **present** as a function in the imports
table — even when not implemented — so `WebAssembly.instantiate` never fails
with a `LinkError` for a real toolchain (`esbuild.wasm`, `tsc.wasm`,
`swc.wasm`). Unsupported calls return `E_NOSYS` (52). The link-surface
guarantee is enforced by `packages/runtime-wasi/src/syscalls/wasi-link.test.ts`.

Legend: ✅ implemented and tested · ⚠️ partial / known caveat / exact-version ceiling · ❌ not
implemented — call returns `E_NOSYS` and behaviour is documented.

| Syscall | Status | Notes |
|---|---|---|
| `args_get` | ✅ | Reads from `WasiOptions.args` |
| `args_sizes_get` | ✅ | |
| `environ_get` | ✅ | Reads from `WasiOptions.env` |
| `environ_sizes_get` | ✅ | |
| `clock_res_get` | ⚠️ | Reports 1 µs for `REALTIME` / `MONOTONIC`; CPU-time clocks → `E_INVAL` |
| `clock_time_get` | ⚠️ | `REALTIME` ← `Date.now()`, `MONOTONIC` ← `performance.now()`; CPU-time clocks → `E_INVAL` (no honest equivalent in browser/Node) |
| `fd_advise` | ⚠️ | Returns `E_SUCCESS` (advisory hint; honest no-op) |
| `fd_allocate` | ❌ | `E_NOSYS` — meaningless for in-memory backend |
| `fd_close` | ✅ | stdio (fd ≤ 2) is a no-op; file/dir fds are removed |
| `fd_datasync` | ⚠️ | Returns `E_SUCCESS` — in-memory writes are immediately durable |
| `fd_fdstat_get` | ✅ | Reports filetype, fdflags, rights bag for files/dirs/stdio |
| `fd_fdstat_set_flags` | ⚠️ | Mutates fd's `fdflags` field; `O_NONBLOCK` on stdin is kept and reported, a read still waits ([*Polling stdin*](#polling-stdin)) |
| `fd_fdstat_set_rights` | ❌ | `E_NOSYS` — per-fd rights downgrade not modelled |
| `fd_filestat_get` | ✅ | Routes to `syncMirror().statSync` for fd's path; reports size + mtime (atime/ctime = 0) |
| `fd_filestat_set_size` | ✅ | Enforces `RIGHTS_FD_FILESTAT_SET_SIZE` (`E_NOTCAPABLE` if absent); resizes fd data locally; shrink/grow zero-fills and writes through to `syncMirror()` when the fd has a path. Invalid/unsafe sizes → `E_INVAL` |
| `fd_filestat_set_times` | ✅ | As `path_filestat_set_times`; stdio → `E_NOTCAPABLE` (uvwasi on a pipe). By the fd's path: a preopen's directory renamed after `new WASI` and its name made again, the new directory's times change (Node: the opened one's). `backlog/runtime-js/cwd-held-directory` |
| `fd_pread` | ✅ | Positional read from fd data; leaves cursor unchanged and enforces `RIGHTS_FD_READ` + `RIGHTS_FD_SEEK` per preview1 (`E_NOTCAPABLE` if absent). Invalid/unsafe offsets → `E_INVAL`; out-of-memory iovecs → `E_FAULT` |
| `fd_prestat_get` | ✅ | Reports preopen type + name length |
| `fd_prestat_dir_name` | ✅ | Copies preopen name into guest memory |
| `fd_pwrite` | ✅ | Positional write into fd data; leaves cursor unchanged, zero-fills gaps, enforces `RIGHTS_FD_WRITE` + `RIGHTS_FD_SEEK` per preview1 (`E_NOTCAPABLE` if absent), writes through to `syncMirror()` when the fd has a path. Invalid/unsafe offsets → `E_INVAL`; out-of-memory iovecs → `E_FAULT` |
| `fd_read` | ✅ | Reads from fd's in-memory data buffer and enforces `RIGHTS_FD_READ` (`E_NOTCAPABLE` if absent); stdin (fd 0) pulls from `WasiOptions.stdio.read` or the `stdin` callback, with a residual buffer for chunked delivery, EOF on an empty chunk / `null` (ADR-0049 — esbuild's `transform` surface feeds source over stdin). Pulls once, only while nothing is read yet, asking for all iovecs' capacity: a multi-iovec read fills them from what is available, as POSIX `readv`; a source errno reaches the guest |
| `fd_readdir` | ✅ | Enumerates VFS dir entries with a real `d_type` (ADR-0041; 7 for a link, ADR-0596) in 24-byte dirents, the last one cut at the buffer's end. Returns `E_NOTDIR` (not `E_BADF`) on a valid non-directory fd so Go/WASIp1 guests (esbuild) treat it as "file, read it as one" rather than a hard error (ADR-0049). Cookie semantics per preview1 — each entry emits `d_next = index + 1`, the call skips entries with `index < cookie`, so paginating guests get every entry exactly once. Stable ordering assumes the backend's `readdirSync` is deterministic for a fixed tree (MemoryFsSync + OpfsFsSync satisfy this) |
| `fd_renumber` | ✅ | Moves fd entry to a new id |
| `fd_seek` | ✅ | All three `whence` modes; enforces `RIGHTS_FD_SEEK` (`E_NOTCAPABLE` if absent); negative results or unsafe offsets → `E_INVAL` |
| `fd_sync` | ⚠️ | `E_SUCCESS`, right for a store in memory; on OPFS it answers before the bytes are durable. Owner: `backlog/runtime-js/fs-write-file-flush-ignored` |
| `fd_tell` | ✅ | Returns current cursor |
| `fd_write` | ⚠️ | Writes through cursor, honors `FDFLAGS_APPEND`, and writes through `syncMirror()` for file fds. Stdio: bytes (a copy) to `WasiOptions.stdio.write` — `node:wasi` and its rows below; a sink errno reaches the guest (after a written iovec: the count written, as POSIX `writev`). Caveat: the `stdout`/`stderr` text callbacks (`runWasi`, the kernel WASI runner) get each iovec decoded alone — a BOM per write dropped, invalid bytes → U+FFFD, a split code point broken (backlog `runtime-wasi/wasi-guest-bytes-decode`). Enforces `RIGHTS_FD_WRITE` — returns `E_NOTCAPABLE` if absent (preview1 errno for rights violations). Directory fds → `E_ISDIR`, stdin → `E_BADF` (was: silent fake success). |
| `path_create_directory` | ✅ | Non-recursive; `EEXIST` mapped from VFS |
| `path_filestat_get` | ✅ | Filetype (7 for a link unless `SYMLINK_FOLLOW`), `nlink`, size, `mtim` at their preview1 offsets; atime/ctime = 0 |
| `path_filestat_set_times` | ✅ | Needs its right on the directory. Each time given, `NOW` or kept; `SYMLINK_FOLLOW` picks the link or its target; a time both given and `NOW`, or an unknown flag → `E_INVAL`. Parity `wasi/filestat-set-times` |
| `path_link` | ⚠️ | `EPERM`, as uvwasi on a filesystem without hard links (ADR-0596); across two Workbench guest mounts `E_XDEV` (75), as uvwasi across two preopens on different filesystems (`hard-link-cross-mount.test.ts`), onto a twin `EPERM` (uvwasi onto a read-only preopen `ROFS`, `backlog/runtime-js/fs-link-onto-read-only-mount-erofs`); what fails before that (`ENOENT`, `EEXIST`, `ENOTCAPABLE` …) as uvwasi for one wrong path. Not as uvwasi: which error comes first when both are wrong; a trailing `/`, an empty path or a NUL, as in the other `path_*` calls (`backlog/runtime-js/fs-trailing-slash-and-empty-paths-not-node`). `path-uvwasi.test.ts`, `backlog/runtime-js/fs-hard-links` |
| `path_open` | ⚠️ | Honours `oflags` (CREAT/EXCL/TRUNC/DIRECTORY) + `fs_rights_base` (zero = spec default-permissive; non-zero is stored and enforced: a file's by fd read/write/resize calls, a directory's by the `path_*` calls and `fd_readdir`, parity `wasi/directory-rights`). Opens directories: a directory target (or `O_DIRECTORY`) yields a `dir` fd with rights clamped to the parent's inheriting set (ADR-0049 — esbuild opens its cwd via `path_open(".")`). Base fd `AT_FDCWD` (`-1`) resolves to the cwd preopen. `fs_rights_inheriting` is intersected with the parent dir fd's inheriting set (downgrade-only handoff); Node refuses a right the directory cannot hand on, `ENOTCAPABLE` (backlog `runtime-wasi/path-open-excess-rights`). Links as Node's `node:wasi` (uvwasi; see *Links and the preopen boundary* below): with `SYMLINK_FOLLOW` a final link is followed by the call (a target leaving the preopen `ENOTCAPABLE`, 32 links `ELOOP`), without it open(2) follows it; `O_CREAT\|O_EXCL` on a link `EEXIST`, `O_CREAT` through a dangling one creates its target. On an existing directory (a link to one included) `O_CREAT` or `O_TRUNC` is `EISDIR`, `O_CREAT\|O_EXCL` `EEXIST`; `O_CREAT\|O_DIRECTORY` `EINVAL` (Linux ≥ 6.4). A directory fd keeps its path as written: a link in it re-pointed later moves what the fd names. |
| `path_readlink` | ✅ | The target as written; `ENOBUFS` when it fills `buf_len` (uvwasi keeps a byte for NUL; ADR-0596) |
| `path_remove_directory` | ✅ | `ENOTEMPTY` for non-empty dirs |
| `path_rename` | ✅ | A rename (directories and links move, a link is renamed, not followed); same-dir or cross-preopen; across two writable Workbench guest mounts `E_XDEV` (75), as uvwasi across two filesystems (`hard-link-cross-mount.test.ts`); a twin on either side `E_INVAL` (28, its `EROFS` unmapped; uvwasi: 75 across filesystems, 69 within a read-only one) |
| `path_symlink` | ⚠️ | Creates a link (ADR-0596). As uvwasi: an absolute target `EPERM`, an empty one `EINVAL`, one climbing above its own start read alone (`../x`, `d/../..`) `ENOTCAPABLE` wherever the link lands |
| `path_unlink_file` | ✅ | `EISDIR` for directories; `ENOENT` for missing |
| `poll_oneoff` | ⚠️ | Holds for a program that polls stdin (a terminal, a pipe, a `< file`, `'ignore'` of the process started directly) and clocks and then reads what was announced: TypeScript 7's `tsc` from the terminal, an npm script and `child_process`; QuickJS-ng 0.19 and CPython 3.14 beside Node by hand (2026-12-24). What falls short is under [*Polling stdin*](#polling-stdin). Clocks, stdin (data, end of input, a `< file` `EPERM`), stdout/stderr, as Node's: which are reported and in what order, a file `EPERM`, without the right or a directory `ENOTCAPABLE`; takes nothing from a stdin shared with other processes; parity `wasi/poll-*`, `tests/browser-unit/wasi-poll-shared-stdin.spec.ts`. Ready fds come before any clock but a relative 0, a past absolute deadline too, as Node's (there a clock with under 1 ms left counts as 0); with none ready the earliest deadline on its own clock wins and a past one returns immediately (Node 24.16.0 can hang on `MONOTONIC` or past deadlines). Absolute `REALTIME` converts once per call, as in `node:wasi` 24.16.0. Linux tracks wall-clock changes during the wait, rifty does not. Unknown fd → its own `EBADF` event (Node loses `userdata`), a wait nothing can end → `EBADF` (Node hangs). A CPU clock sleeps wall time (Node's too), absolute → `E_INVAL`. Without `SharedArrayBuffer` a wait spins |
| `proc_exit` | ✅ | Throws `WasiExit`; `runWasi` surfaces the code |
| `proc_raise` | ❌ | `E_NOSYS` — no signal infrastructure |
| `random_get` | ✅ | `crypto.getRandomValues` (browser + Node ≥ 19) |
| `sched_yield` | ⚠️ | `E_SUCCESS` — JS has no preemptive scheduler to yield to |
| `sock_accept` | ❌ | `E_NOSYS` — no BSD sockets in browser |
| `sock_recv` | ❌ | `E_NOSYS` |
| `sock_send` | ❌ | `E_NOSYS` |
| `sock_shutdown` | ❌ | `E_NOSYS` |

## Summary

- **Implemented (✅):** 27 — `args_*` (2), `environ_*` (2), `fd_close`, `fd_fdstat_get`, `fd_filestat_get`, `fd_filestat_set_size`, `fd_filestat_set_times`, `fd_pread`, `fd_prestat_*` (2), `fd_pwrite`, `fd_read`, `fd_readdir`, `fd_renumber`, `fd_seek`, `fd_tell`, `path_create_directory`, `path_filestat_get`, `path_filestat_set_times`, `path_readlink`, `path_remove_directory`, `path_rename`, `path_unlink_file`, `proc_exit`, `random_get`.
- **Partial / no-op (⚠️):** 12 — `clock_res_get`, `clock_time_get`, `fd_advise`, `fd_datasync`, `fd_fdstat_set_flags`, `fd_sync`, `fd_write`, `path_link`, `path_open`, `path_symlink`, `poll_oneoff`, `sched_yield`.
- **Not implemented — honest `E_NOSYS` (❌):** 7 — `fd_allocate`, `fd_fdstat_set_rights`, `proc_raise`, `sock_*` (4).

## Notes

- The `wasi-link.test.ts` smoke test asserts every name above is a function
  in the `wasi_snapshot_preview1` namespace. New WASI revisions add syscalls;
  the test list must be kept in sync.
- `syncMirror()` is shared with `@riftydev/runtime-js`'s `node:fs` layer per
  ADR-0014, so files written via `fs.writeFileSync` are visible to WASI
  guests and vice versa.
- Symbolic links are VFS nodes (ADR-0596); hard links are not (`path_link`
  answers `EPERM`, `E_XDEV` across mounts).
- `node:wasi` `preopens`: opened as the WASI is made (`uvwasi_init`), then kept as that path. A
  relative one from the cwd's directory after `process.chdir`: moved, its new name; removed,
  `UVWASI_ENOENT`, also when the old name holds a new directory (parity `wasi/preopen-held-cwd`). The
  process's startup cwd is a name, not held (`backlog/runtime-js/cwd-held-directory`).
- ⚠️ After `process.chdir('a')`, `a` renamed to `b` and `a` made again, `node:fs` relative paths act in
  the new `a`, a `node:wasi` relative preopen in `b` (Node: both in `b`). A file one side writes the
  other does not find (`ENOENT`, the guest's errno 44); if the other directory holds a file of that
  name, that one is read or overwritten, silently. A relative `process.chdir` (`.`, `sub`, `..`) after
  the rename also starts from the old name, and a preopen made after it follows
  (`backlog/runtime-js/cwd-held-directory`).
- `node:wasi` `new WASI({ version })` supports `'preview1'` only.
  `'unstable'` (snapshot0 / `wasi_unstable`) is a Node-valid value rifty does
  NOT implement — it loud-throws `NotImplementedError` rather than flatten to
  preview1 under the wrong namespace (backlog
  `runtime-wasi/wasi-unstable-version-support`).

## Links and the preopen boundary

Oracle: Node 24's `node:wasi` (uvwasi) on Linux; `path-uvwasi.test.ts` runs each
row against it live. One behaviour for `node:wasi` and `runWasi` (shared syscalls).

- A path is collapsed lexically first: `..` after a link climbs the link's
  *name*, not its target (`deep/..` is the base even when `deep -> d/sub`). A
  `node:fs` guest on the same tree takes `..` physically (Linux): the two see
  the same tree differently here, as on Node.
- The boundary is lexical, plus the final links the call follows itself
  (`SYMLINK_FOLLOW`): `..` above the base fd's directory, an absolute path, and
  such a link's leaving target are `ENOTCAPABLE`. An absolute target is a guest
  path: under the preopen's own name it is followed, from the preopen's fd. A link before the
  final name, and a final link `path_open` leaves to open(2) (no
  `SYMLINK_FOLLOW`), are walked unchecked — leaving the preopen included. Not a
  sandbox, as Node documents for `node:wasi`: what bounds a guest is its realm's
  namespace (a Workbench guest's mounts, ADR-0531), the one its `node:fs` walks
  (`packages/workbench/src/workers/wasi-guest-links-reach.test.ts`).
- Without `SYMLINK_FOLLOW`, `path_open` on a final link opens what it names
  (open(2), no `O_NOFOLLOW`); with it, the call's own walk — the same tree, a
  different answer from a `node:fs` `open` when the target leaves the base.

## Polling stdin

Not as Node (backlog `runtime-wasi/wasi-stdin-poll-not-node`):

- ⚠️ A child's poll of its parent's own fd 0 (`'inherit'`, also through a shell) asks the parent. While
  that computes, what its fd 0 holds is not there yet and a clock wins over it, where Node's pipe
  already has it; a clock under 50 ms can also lose to input that arrives after it, within those 50 ms.
  What a parent wrote to the `child.stdin` of a `node` child or a shell file is there, whatever the
  parent does; a shell's line (`sh -c`, `shell: true`) runs in the parent's realm and waits for it
  ([process.md](./process.md)).
- ⚠️ After a poll fd 0 is non-blocking, as in Node: a read that would wait is `EAGAIN` (parity
  `wasi/poll-stdin-owner`). Of an inherited fd 0 that read, `fs.read` included, first waits for a parent that computes.
- ⚠️ `O_NONBLOCK` on stdin set or cleared by the guest (`fcntl`) is accepted and changes no read: one
  waits before a poll and is `EAGAIN` after it, whatever the flag. In Node the flag decides. Every Go
  program sets it at start (`tsc` 7 too): here it reads its stdin and its goroutines stop meanwhile;
  in Node a read of a pipe or terminal with nothing in it yet fails, `Try again` (Go 1.27.5).
- ⚠️ `'ignore'` through an asynchronous shell line (`spawn('sh', ['-c', …])`, `shell: true`) polls as an
  ended pipe; Node: `/dev/null`, `EPERM`.
  A `fs.createReadStream` given as a child's stdin polls as a pipe; Node: the file, `EPERM`.
- ⚠️ A stdout or stderr redirected to a file is writable (Node: `EPERM`); fd 0 never is, as `fd_write`
  to it is `EBADF` (Node: writable on a terminal).

## `node:wasi` stdio options

Node's `stdin`/`stdout`/`stderr` are host fd numbers (default 0/1/2). Parity:
`tools/node-parity-runner/cases/wasi/`.

| Behaviour | Status | Notes |
|---|---|---|
| Default options: guest fd 0/1/2 ↔ the process's stdin/stdout/stderr | ✅ | Bytes, synchronous, as `fs.readSync(0)` / `fs.writeSync(1/2)` in the WASI's realm: a BOM per write, invalid bytes and a split code point reach the process unchanged |
| `stdin`/`stdout`/`stderr` = 0, 1 or 2, cross-routed too (`stdout: 2`) | ✅ | |
| Option validation | ✅ | Not an int32 number → `ERR_INVALID_ARG_TYPE`; non-integer / outside 0…2147483647 → `ERR_OUT_OF_RANGE` |
| Host fd > 2 (e.g. `stdout: fs.openSync(…)`) | ❌ | `NotImplementedError('wasi.WASI.options.<name>')` at construction; Node writes to that fd (backlog `runtime-wasi/node-wasi-stdio-fd-routing`) |
| A stdio fd mapped to the other end (`stdin: 1`, `stdout: 0`) | ⚠️ | Guest gets `EBADF` (rifty's stdin is read-only, stdout/stderr write-only); Node follows the host fd — a socketpair reads/writes both ways, a pipe gives `EBADF` |
| Guest stdin read in a process without synchronous stdin (isolate `exec`, SDK `run`, a no-COI or same-realm child) | ⚠️ | EOF. Right where the process has no stdin — isolate and SDK take none, a child spawned with stdin `'ignore'` (Node: `/dev/null` or an empty pipe, EOF; isolate-host corpus row `wasi-guest-stdio-no-stdin`, parity `wasi/same-realm-child-stdin`). Wrong where a no-COI or same-realm child's parent writes `child.stdin`: that stdin arrives only asynchronously, the realm cannot tell it from none, and the guest does not see it (Node reads it; backlog `runtime-js/process-stdin-no-input-never-ends`). `fs.readSync(0)` there stays `NotImplementedError('fs.readSync.stdin')` / `('fs.stdin')`. A COI child (kernel pull stdin) reads its bytes, then EOF; stdin `'ignore'`: EOF at once |
| WASI inside a `worker_threads` thread | ✅ | Guest fd 1/2 are the process's, past the thread's own streams: a `Worker` built with `stdout: true` / `stderr: true` captures nothing of them (browser row `worker-thread-fd-wasi-past-captured-streams`) |
| `ExperimentalWarning` on `require('node:wasi')` | ❌ | Not emitted (backlog `runtime-js/wasi-experimental-warning`) |
