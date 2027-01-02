// `docs/public/compat/fs.md` static inventory (split from `cli.js`, file-size ratchet).
export const fsMatrix = {
  file: 'fs.md',
  title: 'Compatibility matrix — `node:fs`',
  intro:
    'Public claim surface for the runtime-local `node:fs` subset over rifty VFS. Rows cite existing conformance and node-parity coverage.',
  rows: [
    [
      '`readFileSync` / `writeFileSync`',
      '⚠️',
      "A small `readFileSync` result is a pool slice as Node (`Buffer.allocUnsafe(size)`; an empty file spends 8 KiB of it, a `'utf8'` read none, another encoding as Node); callback/promise `readFile` and stream chunks are their own stores, as Node (parity `fs/read-write-buffer-pool`), but for a caller's fd: callback `readFile(fd)` is a pool slice (Node: its own store), and `readFileSync(fd)` from an offset into the file a pool slice of what is left, empty at the end (Node: a view of a store of the file's size; `backlog/runtime-js/fs-js-layer-from-node-sources`). utf8 strings; any TypedArray/DataView (incl. offset and SharedArrayBuffer views) writes its raw bytes, copied: the file never shares memory with a program buffer, written or read (`fs/write-read-buffer-ownership`, `fs/write-array-buffer-view-kinds`); a view's memory and length as Node reads them (`fs/write-view-bytes-intrinsics`). The copy is one memcpy: on the no-COI SDK, whose store copies too, `writeFileSync` of 16 MiB takes 4.8 ms (was 3.3); Workbench, in-process and isolate within noise",
    ],
    [
      'a path that is neither a string, a `Buffer` nor a `URL`',
      '⚠️',
      '`fs.readFileSync({})` throws a code-less `TypeError: fs path must be string, Buffer, or URL` (Node `ERR_INVALID_ARG_TYPE` naming the argument); a URL-like object (a truthy `href`, a `protocol`, no `auth`/`path`), which Node reads as a file URL, is refused the same way (`backlog/runtime-js/fs-path-invalid-arg-type`)',
    ],
    [
      'write `data` that is neither a string nor an ArrayBufferView',
      '⚠️',
      "Node's `ERR_INVALID_ARG_TYPE` on every entry before the file is opened, callback forms at the call; `fs.promises` and a `FileHandle` write what can be iterated, a stream too, item by item (parity `fs/write-data-kinds`). A program that patched `%TypedArray%.prototype` members or replaced global `Uint8Array`/`DataView`/`ArrayBuffer` writes as Node in-process and in the isolate (`fs/write-view-bytes-patched-intrinsics`); on Workbench and the SDK the store transport fails — `backlog/runtime-js/post-guest-paths-use-replaceable-intrinsics`",
    ],
    ['`mkdirSync({ recursive })`', '✅', 'Creates parent directories'],
    [
      '`mode` of `writeFile*` / `appendFile*` / `mkdir*` / `open*` / `createWriteStream`, `mkdtemp*`; `chmod`/`fchmod`, `process.umask`',
      '✅',
      'As Linux (ADR-0596): umask 0o022, new file 0o644, dir 0o755, `mode & ~umask` (`mkdtemp` 0o700); `chmod`/`fchmod` and promise forms, `lchmod` absent (`promises.lchmod` `ERR_METHOD_NOT_IMPLEMENTED`); `stat.mode` carries the type bits; modes kept by rename, copy, persistence and reload. Parity `fs/modes-umask-create`, `fs/chmod-family`, `fs/write-file-atomic-modes`',
    ],
    [
      'permission bits enforced (`EACCES`, `access` `R_OK`/`W_OK`/`X_OK`)',
      '⚠️',
      'Carried, not enforced: a 0o444 file is writable, a 0o000 one readable; `access` answers from the owner bits (`fs/access-modes`). Enforcement — `backlog/vfs/mode-enforcement`',
    ],
    [
      'modes on the per-file OPFS layout (`files`: SDK `initBackend()` without storage, worker boot without storage)',
      '⚠️',
      "Modes are kept in memory and lost on reload. Both `symlinkSync` and async `Vfs.symlink` refuse with `NotImplementedError('opfs.files.symlink')`. The replica layout (Workbench, playground) persists modes and links. Its paired `Vfs.readlink` reads the named link's committed target, even after a failed write. Links in the parents are followed in the live tree (Chromium COI and no-COI, `async-links` specs). `backlog/vfs/opfs-files-layout-modes-links`",
    ],
    [
      '`readdirSync` / `Dirent[]`',
      '✅',
      'Sorted names; `withFileTypes`; `{ recursive: true }` BFS walk + `Dirent.parentPath` (no removed-in-v24 `path` alias)',
    ],
    [
      '`existsSync` / `statSync`',
      '⚠️',
      'The `mtime` of a directory follows its entries, as Linux (`fs/directory-mtime`), kept over a reload; where the store has no time for it (a project stored by an older version, the per-file OPFS layout) it is the time the store was opened. Numeric `Stats` shape/entry identity and `throwIfNoEntry: false` parity; `{ bigint: true }` is a `BigIntStats` as Node on every stat form (see its row); rename and unlink ctime transitions remain incomplete (`runtime-js/fs-ctime-after-rename-unlink`), atime-value fidelity separately tracked.',
    ],
    ['`rmSync({ recursive })`', '✅', 'Tree removal'],
    [
      '`copyFileSync` / `renameSync` / `cpSync`',
      '✅',
      "`COPYFILE_EXCL`, recursive copy, mtime-preserving rename; `cp` `{ filter, force, errorOnExist, preserveTimestamps }`; links: copied as links (relative targets made absolute unless `verbatimSymlinks`), `dereference` as Node's (a filterless `cpSync` tree ignores it for children, as Node's native walk) — `fs/cp-symlinks`; path checks before writing (same entry, directory ↔ non-directory, a link to a directory included, a tree into itself), `promises.cp` on every entry — `fs/cp-check-paths`. Inside a tree, a directory meeting a non-directory may answer another code than Node's, succeed where Node refuses or the other way round (`backlog/runtime-js/fs-cp-nested-type-clash-codes`). `COPYFILE_FICLONE` copies; `COPYFILE_FICLONE_FORCE` is Node's answer on a filesystem without reflinks (compared: Node 24.16.0 on Linux ext4): the open's errors first, then `ENOTSUP` (errno -95) with the destination removed, a file onto itself succeeds — the VFS has no reflinks, so never the clone Node makes on btrfs/XFS/APFS (`fs/copyfile-ficlone-force`)",
    ],
    [
      '`openAsBlob(path[, { type }])`',
      '⚠️',
      'Reads VFS bytes into a resolved Blob (default type `""`); a path it cannot open throws at the call, as Node (`fs/open-as-blob`). Read eagerly: a later change of the file leaves the Blob readable (Node: `NotReadableError`), and a directory is refused at the open (Node opens it, its read rejects `NotReadableError`) — `backlog/runtime-js/fs-open-as-blob-eager-read`',
    ],
    [
      '`lutimesSync` / `futimesSync` / `futimes`',
      '✅',
      "lutimes sets a link's own times (syscall `lutime`); `EBADF` (syscall `futime`) on a bad fd",
    ],
    [
      '`utimesSync` / `lutimesSync` / `futimesSync` sub-millisecond times',
      '⚠️',
      'Cut to whole milliseconds (Node keeps them: 100 ns measured on APFS) — `backlog/runtime-js/utimes-sub-millisecond-truncated`',
    ],
    ['Encoding reads', '✅', 'utf8, utf16le, latin1/ascii, hex parity cases'],
    ['Path resolution with `process.cwd()`', '✅', 'Relative fs paths anchor at runtime cwd'],
    ['Callback `readFile` / `writeFile`', '✅', 'Node-style error-first callbacks'],
    [
      'Async completion turn (callbacks, `fs.promises`)',
      '⚠️',
      "As Node's threadpool round trip: every call takes an operation turn, then an I/O completion turn, so a chain of fs calls yields to timers and the immediates queued beside a call run first; a callback form fixes its options, path and positions at the call and throws a non-function callback there (`makeCallback`); the process end (`exit()`, a fatal error) runs submitted operations, no callback (Node joins its pool); `Dir` reads one batch of `bufferSize` per request, the rest on `process.nextTick`; cost: one more host turn per call than main's microtask chain (PR #468 cost table), a one-turn path where rifty knows the turn is not poll tried and dropped (`backlog/runtime-js/loop-phase-of-current-turn`). Declared: one round trip per call, so a multi-round-trip `writeFile` differs where Node opens first — bytes mutated in a `setImmediate` (rifty `1,2,3`; Node races — both results from the main module, a timer or an immediate, `9,9,9` in every measured run from an `fs.stat` callback), `writeFile` + `exit()` in one tick (Node `\"\"`, rifty the data; so an abort inside an `'exit'` listener is too late: Node writes nothing, rifty all of them): `backlog/runtime-js/fs-async-op-io-rounds`; `fs.read(0)` (stdin) keeps its own path, its callback outside the turn: `backlog/runtime-js/fs-read-stdin-turn`; the order of a completion against timers and immediates is Node's on the in-process host; Workbench/SDK run a due 0 ms timer before an immediate queued in an fs callback, the isolate either way by race (a `promises.readFile` callback's immediate-before-timer, Node's and main's on Workbench/SDK, is now the timer first), and every call takes two turns, so where Node races (the pool done or not by the next poll: a call from a timer, an immediate, the main module) rifty gives the late order; from a timer in-process also `I,cb,T`, which Node never gave: `backlog/runtime-js/loop-phase-of-current-turn`. Parity `fs/callback-turn-order`, `fs/callback-phase-order`, `fs/async-arguments-at-call`, `fs/dir-read-turns`",
    ],
    [
      'Buffer mutated while an async write is pending',
      '⚠️',
      "A mutation after the write completed never reaches the file; one in the caller's synchronous turn or a microtask after `promises.writeFile`/`appendFile`, callback `writeFile`/`appendFile`, or a `WriteStream` write before `open`, lands, as in Node (`fs/async-write-buffer-moment`, `fs/callback-turn-order`). Not Node: an open `WriteStream` takes the bytes at the call — `backlog/runtime-js/fs-write-stream-node-source`; one in a `setImmediate` after a multi-round-trip write never lands in rifty; in Node it lands by race, in every measured run when the call is made from an `fs.stat` callback — `backlog/runtime-js/fs-async-op-io-rounds`. After `fs.write(fd)` a mutation in the caller's turn, a microtask or a `nextTick` races in Node's threadpool (macOS mostly 9,9,9; Linux CI 1,2,3), not pinned",
    ],
    [
      'Callback `fs.appendFile` / `fs.rm`',
      '⚠️',
      'Over their `fs.promises` forms, in the I/O turn shape above; `rm` checks its options at the call. An fd instead of the path (`appendFile(fd, data, cb)`, `writeFile(fd, …)`, their sync forms) writes through the fd at its offset (`O_APPEND`: its end), no open, no truncation; zero bytes to a read-only fd are `EBADF` in the callback forms, nothing in the sync ones, as Node. A recursive `rm`/`promises.rm`/`rmdir` of a plain path that exists is one `lstat` (`rmdir`: after its own) and one store remove; a missing name, the root (`/.`) and a refused tree go to the `rimraf` walk of Node, which gives its error and leftovers (a layer refuses before removing anything). On the SDK host a tree holding an install claim goes whole, as with `rmSync`. Declared, as on main: `d/..` leaves the entries of the parent after `d` (`backlog/runtime-js/fs-rm-async-dotdot-operand-not-node`); `rmSync` of a refused tree removes nothing (`backlog/runtime-js/fs-rm-sync-refused-subtree-all-or-nothing`). Parity `fs/append-file-rm-callbacks`, `fs/module-members-real`, `fs/file-signal-live-equals-none`, `fs/rm-recursive-forms`, `fs/rm-recursive-open-file`, `fs/rm-recursive-watch`',
    ],
    [
      '`signal` of `readFile` / `writeFile` / `appendFile` and their `fs.promises` forms',
      '⚠️',
      "Node v24.16.0's checks (`validateAbortSignal`, `checkAborted`) on every host: a bad `signal` is `ERR_INVALID_ARG_TYPE` (an object without `aborted`, `{}`, too; fs/promises' second, unnamed check gives Node's own `ERR_INTERNAL_ASSERTION`); aborted before the call, `AbortError` (`cause` = `reason`), the callback called inside the call, nothing written; `abort()` in the same tick or a microtask, `AbortError`, a write leaving only what its open made (`w` empty, `a` as it was); a path read makes main's one store call and, in the same turn, the late option reads, fs/promises' `StringDecoder` and the decode; in the settling turn the abort check (an abort in an immediate is `AbortError`; it wins over a directory's `EISDIR` under a non-writing flag and a non-readable flag's `EBADF`, as Node's), then that failure or the decoded result (a `signal` put into `options` after the call, by an immediate, is not seen: that item); a caller's-fd read aborted before it runs yields no bytes and no error, as Node's; a live, never-aborted signal is no signal (matrix `fs/file-signal-live-equals-none`); a signal adds no store call (`fs-signal-vfs-calls.test.ts`). A call without a signal is main's, except (towards Node): a non-int32 number as the path is `ERR_INVALID_ARG_TYPE` (main `EBADF` / a code-less `TypeError`); the promise forms refuse a caller's fd (`ERR_INVALID_ARG_TYPE`: a program passing an fd to `fs.promises.readFile` worked on main and is refused, as in Node); `promises.readFile(…, { encoding: 'buffer' })` of a directory, with `w`/`a`, or of a missing file with a creating flag is `ERR_UNKNOWN_ENCODING` (main `EISDIR`/`EBADF`); `promises.readFile` with an encoding builds a `StringDecoder`, so it calls `Buffer.alloc` live, as Node's (main did not); Parity `fs/file-signal` (in-process, isolate `exec`/`runCode`, Workbench and SDK `node-file-parity` row `fs-file-signal`; Node 300/300 per row); rows `fs-signal-exit*`, `fs-no-signal-stacks`. Not Node, one declared class (`backlog/runtime-js/fs-async-op-io-rounds`, Node's open is its own round trip): an abort after the operation's first host turn — an immediate, a timer, a sibling fs completion — is too late for a write (it completes `ok` with its data) or a caller's-fd read (its bytes delivered); Node, called from an fs completion, stops (`ABORT_ERR`, the open alone), from a timer or an immediate it races (counts by calling context: that item); a path read sharing such a signal is `ABORT_ERR` where Node's has finished `ok`; Node checks `aborted` before each 512 KiB chunk and can stop mid-way, rifty performs the operation whole — a write and an fd read check a fixed number of times, a path read checks as often as Node's but on bytes already read (it stops nothing mid-way); any other store failure (`EIO`, a file unlinked mid-read by another party) is reported even when the signal was aborted (Node, opening first: `ABORT_ERR` when it came after its open — fault rows `fs-signal.fault.test.ts`); a write reads `signal`/`aborted` before its open (a throwing getter: Node's file opened, its callback form an uncaught error; rifty's file as it was, the callback gets it); a read takes its bytes before Node's late reads (a file rewritten in an `encoding` getter: Node the new content, rifty the old) (rows `fs-signal-too-late-*`, `file-signal-too-late-program.ts`, every host; Node's distributions there). On browser hosts the `cause` of a signal aborted without a reason carries the browser's message (`signal is aborted without reason`, Node `This operation was aborted`) — `backlog/runtime-js/host-abort-signal-default-reason-message`. A bad fd's or a bogus flag's error (`backlog/runtime-js/fs-read-argument-errors-not-node`).",
    ],
    [
      '`fs.promises` file ops',
      '⚠️',
      "`readFile`, `writeFile`, `appendFile` (a `FileHandle` in the path's place: from its offset), `readdir`, `copyFile`, `rename`, `rm`, `rmdir`, `cp`, `access`, `utimes`, `lutimes`, `mkdtempDisposable` (below Chromium 127, rifty defines `Symbol.asyncDispose` = `Symbol.for('nodejs.asyncDispose')` in owned worker realms matching Node v20.19 so downleveled `await using` disposes cleanly; unowned/page-realm direct calls keep `Symbol` untouched and fail loudly without a pre-load polyfill), `open` (row `FileHandle`); `lchmod` rejects `ERR_METHOD_NOT_IMPLEMENTED` as Node on Linux. Parity `fs/module-members-real`. A rejected call's `stack` lacks the awaiting program's `at async` frame where Node has it (`backlog/runtime-js/fs-promises-error-async-frame`)",
    ],
    [
      'fd table',
      '✅',
      "`open`/`close`/`read`/`write`/`readv`/`writev`/`fstat`/`ftruncate`/`fsync`/`fdatasync`, callback and sync; `read`/`readSync` fill any view (`fs/read-into-any-view`); sequential and positional IO; `read`/`readSync` move only their range, `write`/`writeSync`/`writev` only their bytes on every host but OPFS persistence (row «fd write cost per host»), `bigint` positions (ADR-0576, `fs/read-positional`); `util.promisify` of `read`/`write`/`readv`/`writev` resolves Node's named objects (`fs/promisify-fd-shapes`). Writes as Node v24.16.0 on Linux: a position that is not a safe integer >= 0 (`NaN`, a bigint, a string, …) is the fd's offset (`fs/fd-position-values`); zero bytes change nothing (`fs/fd-write-zero-length`); an append fd writes at the end whatever the position, and a write at a position leaves the offset (`fs/fd-append-positional-write`)",
    ],
    [
      'A descriptor, or a stream over it, whose file is renamed, unlinked or replaced',
      '✅',
      "The file it opened, as Node, on every host (ADR-0645): 16 ways to change the file × 16 moments and calls against Node v24.16.0 in the Workbench, the no-COI SDK and the isolate (`open-file.cjs`), changed by this process or another (`fs-open-file-other-process`); every call by descriptor and `FileHandle` (`fs/open-file-outlives-its-name`). An unlinked file is `nlink` 0 and lives in memory, never persisted, until the last close; the end of its process closes it, a kill too. Not a command in the no-COI SDK's own realm: what it left open stays so until the sandbox ends (`backlog/runtime-js/no-coi-command-leftover-fds`). A close costs no exchange: the owner lets the file go at one of the process's next `open`s, 10 000 files each, or at its end. A no-COI child's own children share its table: their files are let go when the top child ends. `EMFILE` at 524 288 descriptors (stdio among them), Linux's hard limit, which Node takes. Between processes an `open` for writing of a path with no link or `..` is one step, as Node's (`fs-open-for-write.fault.test.ts`). Not yet through a link or a `..`: a file renamed over one it has just created is the one it gets, and one renamed away under `open(…, 'w')` is `ENOENT` (`backlog/runtime-js/fs-open-create-in-one-step`), WASI descriptors (`backlog/runtime-wasi/wasi-fd-write-by-range`), and after `cp`, the next row.",
    ],
    [
      '`cp` over an existing file',
      '⚠️',
      "Where Node unlinks it first (a file; a `promises.cp` tree; a `cpSync` tree with a `filter`; not `copyFile`, not a `cpSync` tree without a filter: in place, as Node), this process's fds on a file the copy writes over are `ENOENT` permanently for read, write, `fstat`, `ftruncate`, `futimes`, sync and callback (Node: the old file), never the new file, also with a write racing the copy; a copy rifty refuses before calling the store leaves them (`fs/cp-replaces-file`). Declared (`backlog/runtime-js/fs-cp-replaced-file-identity`): the destination keeps its `ino` and `birthtime`; once the store is called the fds are `ENOENT` whatever it answers — also after a copy it refuses (quota, a claim path, a refused file) or stops midway, and when the same bytes are copied again (Node reads the old bytes); an fd of another process or worker realm sees the new file; a failed copy leaves the old file.",
    ],
    [
      '`fs` on stdio descriptors 0–2',
      '⚠️',
      "COI: `read`/`readSync`/`readFileSync(0)`, `fstat` of 0–2, callback and sync (a terminal: character device; `|`: FIFO; a `child_process` pipe: socket; `>`/`2>` a file: that file's stat; `/dev/null`: its device), `closeSync(0)` and `write`/`writeSync(1\\|2)` use raw descriptors; writes bypass replaced `process.stdout.write`. Pipe positions throw `ESPIPE`, and so does a write by position when fd 1 or 2 is a file (Node writes there: `backlog/runtime-js/fs-write-position-on-file-stdio`). Declared: fd 0 on a `child_process` pipe is a FIFO (Node: a socket); a pipe's or terminal's `ino`, times and owner are not Node's; a redirect's file may not have a program's last writes yet when it asks for the size, by `fstat` or by path (`backlog/kernel/redirected-output-reaches-its-file-later`). `NotImplementedError('fs.fstat')` for 1 and 2 where rifty does not know them: a program of the no-COI SDK, its children with `inherit` too (`tests/no-coi/no-coi-child-process-commands.spec.ts`); a file renamed or removed since; a child given another stream of the program than its stdout, stderr or an open file (`cat.stdin`, `fs.createWriteStream(null, { fd: 1 })`). After a `cpSync` of a file over the file of fd 1 (Node unlinks it, row «`cp` over an existing file») Node tells the old file. rifty, as measured: `NotImplementedError('fs.fstat')` to a program or a child that made the copy, and to the child such a child then starts with `inherit`; the new file to a running child whose parent made the copy (`promises.cp` too), to a child started after its parent's copy on an fd opened before it, and to a running thread whose main thread made the copy. Other combinations are not measured (`backlog/runtime-js/fs-cp-replaced-file-identity`; parity `child_process/same-realm-output-cp`, `tests/browser-unit/fstat-stdio.spec.ts`). A `node` child in its parent's realm (`createSandbox` without a toolchain) is told its fds 1 and 2 as a Worker child is, `inherit` what its program knows: the sandbox's own program knows neither, so its child with `inherit`, `fork`'s default too, is refused (parity `child_process/same-realm-stdio-fstat`, `tests/browser-unit/same-realm-stdio-fstat.spec.ts`); on a terminal its `fstat` is the terminal but `isatty`/`isTTY` are false (`backlog/runtime-js/same-realm-child-terminal-istty`); its fd 0 is `NotImplementedError('fs.stdin')` (`backlog/runtime-js/same-realm-child-process-object-shape`). Kernel pull stdin (ADR-0542); `tests/browser-unit/fs-stdio-fds.spec.ts`, `tests/browser-unit/file-stdout.spec.ts`, `tests/browser-unit/fstat-stdio.spec.ts`; parity `fs/fstat-stdio`, `process/tty-fstat`.",
    ],
    [
      'No-COI synchronous stdin',
      '❌',
      "`readSync`/`readFileSync(0)` throw `NotImplementedError('fs.readSync.stdin')`: no-COI children receive push-MessagePort stdin, without a pull pipe. Async `fs.read(0)` and `process.stdin` work.",
    ],
    ['`truncate` / zero fill', '✅', 'Sync and promises paths'],
    [
      '`mkdtemp` / `opendir`',
      '⚠️',
      'Sync, callback and promises; async directory iteration. A throw from the callback of a `Dir` read that fetched an entry by I/O is uncaught, where Node calls the callback again with it: `backlog/runtime-js/fs-dir-read-callback-throw`',
    ],
    [
      '`Dir[Symbol.dispose]()` / `Dir[Symbol.asyncDispose]()`',
      '❌',
      'Absent on both browser hosts. Use `closeSync()` / `close()` — backlog `runtime-js/fs-dir-disposal`',
    ],
    [
      '`Dir#entries()`',
      '❌',
      "Node's alias of `dir[Symbol.asyncIterator]` reads `undefined`; `for await (const e of dir)` works — backlog `runtime-js/builtin-alias-members`",
    ],
    [
      '`createReadStream` / `createWriteStream`',
      '⚠️',
      'Node v24.16.0’s `ReadStream` and `WriteStream` over the host fd table, including `fd`, `FileHandle`, custom `fs`, ranges, abort and `autoClose`. Supported flags, and scheduling depend on the VFS and fd backend. See the stream-object and scenario matrices.',
    ],
    [
      '`fs.watch`',
      '⚠️',
      "Conformance covered as cooperative VFS watch subset, not OS-native watcher semantics; polled every 250 ms by default (a watched file also halfway); a poll reads the tree only when the project was written since the last one (ADR-0701; not on the isolate host, it reads each time); one write reported in one turn to all watchers of a process with one interval; on a host without `scheduler.postTask` (isolate host, older Chromium) a zero-delay timer set by one listener can run before the next watcher hears the write; a watched directory removed reports its lost entries, not `rename` with its own name (`backlog/runtime-js/fs-watch-removed-directory-own-rename`); a watched file is its path: after a rename over it the watcher goes on with the new file, Node on Linux stays with the old one and hears no later save; `throwIfNoEntry` as Node's (parity `fs/watch-missing-target`); `null` options accepted, invalid encoding value rejected before target existence (Node order); a no-COI child whose owner gives no answer to the target's stat (busy 30 s) asks once more (`no-coi-watchfile-first-stat.spec.ts`), none again (silent 60 s) throws the transport error, never a watcher that tells nothing: a missing path with `recursive` too, a `504` instead of Node's silent watcher; a directory whose first snapshot (a read of any entry) got no answer after its stat did does not tell an edit before its first answered poll (`backlog/runtime-js/fs-watch-directory-base-unanswered`)",
    ],
    [
      '`fs.watchFile` / `fs.unwatchFile`',
      '✅',
      'Poll-based; listener receives the same `Stats` class `statSync` returns (missing target = one zeroed call after the first stat, before any poll, parity `fs/watchfile-missing-told-at-first-stat`; removed and back: `prev` is the last stat that existed, parity `fs/watchfile-prev-last-existing`); uint32 `interval` validation (`ERR_OUT_OF_RANGE`, 0 valid); the first stat is the base an edit before the first poll is told from (parity `fs/watchfile-edit-before-first-poll`): a no-COI child whose owner gives no answer (busy 30 s) asks once more, and that answer is the base (`no-coi-watchfile-first-stat.spec.ts`); none again throws the transport error `statSync` throws',
    ],
    [
      '`fs.watch` buffer/exotic filename encodings',
      '❌',
      "`encoding:'buffer'` and non-UTF-8 filename encodings throw `NotImplementedError` only where Node would succeed (missing target stays `ENOENT`); UTF-8 string filenames are the claimed subset",
    ],
    [
      '`{ bigint: true }` stats (`statSync`/`lstatSync`/`fstatSync`/callback/promises/`FileHandle.stat`/`watchFile`)',
      '✅',
      "Node's `BigIntStats`: keys in Node's order, every field a bigint, `*Ns` from the store's millisecond time (no finer source), `*Ms` = `*Ns` / 10^6, Date accessors settable, `is*` from the mode; errors keep their priority (`ENOENT`, `EBADF`). Parity `fs/stats-bigint`",
    ],
    [
      '`statfsSync`',
      '❌',
      "Present, every call throws: own enumerable member with Node's descriptor, so `import { statfsSync } from 'node:fs'` links (vitest 4.1.11 `cli-api`). A call throws `NotImplementedError('fs.statfsSync')` — no synchronous browser source for the numbers, never a fabricated value; `typeof` feature detection sees a function (ADR-0443). The async forms have one (next row): the browser answers later, and this call cannot wait. Parity: `modules/builtin-loud-members-link`",
    ],
    [
      '`statfs` / `promises.statfs`',
      '⚠️',
      "A project stored in the browser (OPFS), with and without COI: the numbers of `navigator.storage.estimate()`, the room the browser gives the whole site, not the disk: `blocks` from its `quota`, `bfree` = `bavail` from `quota` − `usage`, as the browser says them. `bsize` = `frsize` = 4096 is the unit of the counts. No browser tells the filesystem's type or counts its files: `type`, `files` and `ffree` are 0, as statfs(2) has a field a filesystem does not define. Arguments, `bigint` and errors as Node. A project in memory (`ephemeral`, or OPFS missing) and the isolate host: `NotImplementedError('fs.statfs')`, nothing measures that store. Parity `fs/statfs`, browser-unit and no-COI `statfs.spec.ts`",
    ],
    [
      'A NUL in a path; `utimes` edge times',
      '✅',
      "A NUL throws Node's `ERR_INVALID_ARG_VALUE` (`existsSync` answers `false`); `utimes` as Node 24.16.0: an invalid `Date` keeps the time, a negative number is now, a NaN/Infinity number is `ERR_INVALID_ARG_TYPE` — no non-finite time is stored. Parity: `fs/path-nul-and-utimes-edge-times`",
    ],
    [
      '`utimes` with a time past 2^63 ns',
      '⚠️',
      "Node's darwin answer on every host: saturates at ±2^63 ns, its sign as libuv's (a string below −2^63 s wraps to the top). Node on Linux refuses with `EINVAL`, rifty stores the time. Parity compares it exactly on darwin hosts only: `fs/path-nul-and-utimes-edge-times`",
    ],
    [
      'symbolic links: `symlink`, `readlink`, `lstat`, `realpath` (+ `.native`), `Dirent.isSymbolicLink`, `opendir`, `rm`/`unlink`/`rename` of a link',
      '✅',
      'As Linux (ADR-0596): file/dir, relative/absolute and dangling links; a walk follows at most 40 (`ELOOP`), counted across its components; `..` after a link is physical; what a path asks for (a trailing `/` or final `.`: a directory, its link followed; the root `/`, `/.`, `/..`: `rmdir` `EBUSY`/`EINVAL`/`ENOTEMPTY`, `writeFile` `EISDIR`; the empty path `ENOENT`, every call) read once by vfs `askedPath` — not Node where a member checks its other arguments only after the path (314 of 1884 cells of `fs/path-argument-forms`, declared; `backlog/runtime-js/fs-argument-checks-before-path`); `rm -r` never follows; in the Workbench (COI), a write of `package.json` in a directory of the project whose `node_modules` is a link a program made to an installed `node_modules` may fail with `ELINK` (`backlog/npm-client/package-json-beside-a-linked-tree-elink`); the module loader keys a module by its real path (CJS and ESM, no `--preserve-symlinks`). Parity `fs/link-walk-matrix` (+ async shards), `fs/link-hops-across`, `fs/walk-root`, `fs/string-trapped-read`, `fs/path-argument-forms`, `fs/path-argument-checks`, `fs/symlink-basic`, `fs/symlink-walks`, `fs/realpath-links`, `fs/readdir-opendir-links`, `fs/dotdot-physical`, `modules/symlinked-packages-*`, `modules/pnpm-layout`, `modules/pnpm-express-real`',
    ],
    [
      '`link`/`linkSync`, `promises.link` (hard links)',
      '⚠️',
      "The VFS has no hard links (ADR-0596): on one mount `EPERM: operation not permitted, link 'a' -> 'b'`, as Linux on such a filesystem (read live on `mqueue`), and nothing is made. Across two mounts of the Workbench guest (the project, `/tmp`, `/home/rifty`, `/usr/local`, a twin) `EXDEV: cross-device link not permitted`, as Linux across two filesystems (read live: the temp dir, `/dev/shm`, `/dev/mqueue`); a new name on a twin `EPERM` (Linux `EROFS`, `backlog/runtime-js/fs-link-onto-read-only-mount-erofs`); the no-COI SDK and the isolate are one filesystem. pnpm copies on either, after two failed links per importing worker across mounts (pnpm 11.5.2) (its store is in `/home/rifty`), as Node with its store on another device; a program with no copy path does as on such a filesystem: `fs-extra` 11 `ensureLink` fails, `tar` 7 leaves the linked file out with a warning only (`strict`: an error). The argument checks, `ENOENT`/`ENOTDIR`/`ELOOP` of either path and `EEXIST` come first, as Node, except that here an empty new path is `ENOENT` even when the old path has an error of its own. `nlink` of a file is 1. Parity `fs/hard-link-refusals`, `hard-link-unsupported.test.ts`, `hard-link-cross-mount.test.ts`; `backlog/runtime-js/fs-hard-links`",
    ],
    [
      '`fsync` / `fdatasync` (callback, sync, promise, `FileHandle.sync`/`datasync`)',
      '⚠️',
      "Answered by the store of the fd's file. Persisted OPFS (Workbench, SDK with storage, the replica layout): answered in the call, as ZFS `sync=disabled`; the file and every write before it go in the next batch — one batch interval (100 ms) after the previous admission, plus the commits it queues behind (behind a ~330 ms commit of 48 MiB: when it lands) — and are on OPFS when that batch's commit lands; a tab killed sooner reopens at an earlier state in the same order, never torn (a database loses its last transactions, not its consistency; ADR-0682), but for a child's write over 256 KiB, which crosses in pieces and may reopen holding the first. The interval runs on the owner's timer: a busy loop, a throttled background tab or a frozen one delays it. While an earlier save failed, a call waits for the drain of every operation before it, as the `files` layout, and is `EIO` if that save was of the file, a directory above it or, for a directory, an entry in it; the `flush()` report carries it too. A failed save of synced writes goes again with each next batch until one lands; after `k` refused commits in a row the next waits min(100 ms · 2^`k`, 3.2 s). A store nothing persists (in-process and isolate memory, an ephemeral Workbench, `LayeredFsSync`) succeeds at once; `initBackend()` without storage (the `files` layout) waits for the drain of every operation before the call; a child over the sync bridge (COI, no-COI) blocks on its owner's answer (`fs.fsync`). An fd whose file left its path still syncs, as Node. A wait keeps its program running, as Node's request; the program's end drops it, callback unheard (`fs-fsync-hold.fault.test.ts`). Waits one drain answers end one by one, each in a completion turn of its own: an `exit()` or fatal error in one's callback drops the others, no later callback or write, as Node (but a throw in a `.then` of `FileHandle.sync()`, as of any `fs.promises` call, is heard on browser hosts a task later, and the next one's `.then` runs first: `backlog/runtime-js/late-unhandled-rejection-drain`; after a throw an `'uncaughtException'` listener hears, the ticks and promise jobs it queues run before the next callback and its immediates after, where Node runs the callback before them all or after them all — so on every store, and in these waits since B05: `backlog/runtime-js/loop-phase-of-current-turn`; `fs-late-answer-exit.fault.test.ts`, browser-unit `fs-late-answer-exit.spec.ts`, no-COI `no-coi-persistence.fault.spec.ts`). Fault rows `opfs-sync-fsync.fault.test.ts` (files: wait, `EIO`, reload after fsync; replica: answer in the call, the spaced batch, a kill before it, under an install's hold, the wait and `EIO` after a failed save, the refusal spacing), `opfs-replica-carry.fault.test.ts` (refused commits over random scripts), `sqlite-replica-crash.fault.test.ts`, `sqlite-replica-refused-batch.fault.test.ts`, `sync-rpc-fs-write-range.test.ts`; browser `sqlite-cut.spec.ts` (`node:sqlite`, tab cut, integrity and a prefix); parity `fs/module-members-real`",
    ],
    [
      '`fsyncSync` / `fdatasyncSync` in the realm that owns an OPFS store',
      '⚠️',
      "Persisted OPFS (replica): answered at once, the guarantee of `fsync` (row above). While an earlier save failed it cannot wait as the callback and promise forms do: it answers in the call, `EIO` if that save was of the file, a directory above it or, for a directory, an entry in it, else success — the program is not held at its next fsync, and an fsync after a rewrite that heals the failure is `EIO` until that rewrite's batch lands (ADR-0682; `no-coi-persistence.fault.spec.ts`). `initBackend()` without storage (the `files` layout): `NotImplementedError('fs.fsyncSync')` — its drain is asynchronous on the thread that runs it, so a sync wait would never end; the callback and promise forms wait. Children of that owner are not affected",
    ],
    [
      '`flush: true` of `writeFile` / `appendFile` (callback, sync, `fs.promises`)',
      '❌',
      "Checked, then dropped: the call answers before the bytes are durable (Node: after `fsync`); a store nothing persists has nothing to wait for. A stream's `flush` calls `fsync` (row above). Owner: `backlog/runtime-js/fs-write-file-flush-ignored`",
    ],
    [
      'A sync call near the end of the stack, in the realm that owns an OPFS store (by the code: the SDK without isolation)',
      '⚠️',
      'May lose its change silently, or stop the saving: whether it throws `RangeError` or returns, its change can be in memory and not on the disk while `flush()` reports 0 failures, or nothing after it is saved until the storage is opened again; a later call may also take from the disk what was saved before, and a `flush()` or `fence()` called there may lose the changes made before it. `backlog/vfs/opfs-drain-enqueue-out-of-stack-never-settles`, `backlog/vfs/opfs-sync-call-out-of-stack-tears-the-tree`',
    ],
    [
      "Many concurrent reads of the replica's async view (`asyncVfs()` after `initBackend` with storage, in an embedder's own Worker) behind thousands of writes not yet saved",
      '⚠️',
      "Each read behind a pending write waits for every pending write, at a cost of its own: memory held grows with reads × pending writes. `createReadStream` imported from `@riftydev/runtime-js/builtins/fs` there reads through the same view. Measured 2027-01-01 (not a promised limit): N writes then N reads, Node v24.16.0 2.8 GB at 4 096, out of memory at 6 000; Chromium 148, a Worker, the tab crashed at 8 000, answered at 6 000. The Workbench, the playground, a guest's `fs` and `git` of a `Shell` do not read this way. `backlog/vfs/replica-read-barrier-promises-grow-with-pending-ops`",
    ],
    [
      'fd write cost per host',
      '⚠️',
      "A write by descriptor (`write`/`writeSync`/`writev`, `FileHandle.write`, a `WriteStream`'s burst, `writeFile`/`appendFile` on an fd) moves its bytes, not the file's (ADR-0576 correction 2026-12-09; counted at the store seam, `fs-write-cost.test.ts`): in-process and isolate memory write in place into a buffer that doubles; a COI or no-COI child sends pieces of at most 256 KiB, each its bytes + 14 + the path, the owner reads nothing (`sync-rpc-fs-write-range.test.ts`); a whole-file write crosses as binary `fs.writeChunk` pieces of at most 256 KiB, the later ones appended on the owner without reading the file (relayed through a parent: `fs.writeRange`; `sync-rpc-fs-write-chunk.test.ts`). Not by range: an OPFS store copies the whole file per write in the `files` layout and once per commit in `replica` (`backlog/vfs/opfs-persist-by-range`); Workbench's publication of a child's write the Files view reads scans the project, O(project files) — a write to `/tmp`, `$HOME` or under `node_modules`/`.git`/`dist` publishes nothing (ADR-0599) (`backlog/perf/workbench-guest-write-cost-grows-with-project`); WASI `fd_write` rewrites the whole file (`backlog/runtime-wasi/wasi-fd-write-by-range`)",
    ],
    [
      'A write longer than 256 KiB from a child, seen by another realm mid-write',
      '⚠️',
      "It goes as pieces, each the next at the previous end: a reader in another realm between them sees the old length or a written prefix, never bytes not written; a failed piece (the file removed meanwhile) reports its error and leaves the pieces before it (Node: one `pwrite`, a reader sees all or what the kernel wrote). An `O_APPEND` write appends each piece: another realm's append between them lands between them, nothing is lost (Linux: one `write(2)`, the two appends never interleave). `writeFileSync` too: another realm's write of the same file between its pieces leaves the file longer than either wrote it (`backlog/runtime-js/child-long-write-beside-another-writer-grows`). Fault rows `sync-rpc-fs-write-range.test.ts`",
    ],
    [
      '`fs.promises.open` / `FileHandle`',
      '⚠️',
      "Node's members over the fd table: `read`/`write`/`readv`/`writev` with a handle's offset or a position, `O_APPEND`, sparse writes; `readFile`/`writeFile`/`appendFile` from its offset; `stat` (`bigint`), `chmod`, `truncate`, `utimes`, `sync`/`datasync`, `close` (`'close'`, waits for running operations, `fd` -1, a second close), use after close `EBADF` named by the operation, `await using` (in owned Node workers rifty fills missing `Symbol.dispose` / `Symbol.asyncDispose` with Node v20.19's registry keys, so downleveled `await using` closes `FileHandle` on Chromium 108; direct unowned/page-realm calls leave `Symbol` untouched and fail loudly without a pre-load polyfill), `fs.promises.readFile`/`writeFile`/`appendFile` given a handle; a handle left unclosed is closed when collected with Node's two warnings (`unclosed-filehandle.test.ts`). Parity `fs/filehandle-methods`, `fs/filehandle-links-modes` (through a link and a dangling one), `fs/async-write-buffer-moment`, `fs/fd-arguments-mutated-after-call`. Named refusals (❌): `readableWebStream` and `getAsyncId` (`backlog/runtime-js/fs-filehandle-named-gaps`), `chown` (path form only). `createReadStream`/`createWriteStream`/`readLines` use the handle as the stream fd. `for await` over `readLines` as Node (parity `readline/async-iterator`)",
    ],
    [
      'A buffer detached or shrunk during an async fd read or write',
      '⚠️',
      "`FileHandle.read`/`write`/`readv`/`writev`/`writeFile`/`utimes` and `fs.read`/`write`/`readv`/`writev`/`futimes` take the fd, a view's memory and length, a buffer list, options and times at the call, as Node (parity `fs/fd-arguments-mutated-after-call`). A buffer `transfer()`ed, or `resize()`d below the requested range, before its I/O: rifty refuses with `NotImplementedError('<member>.bufferDetachedInFlight')` before writing or reading that request (`fs-held-at-call.test.ts`; a `writeFile` over 512 KiB keeps the chunks written before): JS cannot reach moved memory. Node v24.16.0: a plain buffer's `transfer()` keeps the memory (the bytes written, the moved buffer filled), a resizable one's races (`EFAULT` or stale bytes), a `resize()` writes zeros past the new length, `writeFile` writes its first 512 KiB chunk then rejects `RangeError`. A range left intact (a grown buffer, a zero-length request) works as Node. A buffer's contents changed after the call: Node races its threadpool (38/40 the changed bytes); rifty reads them at the I/O",
    ],
    [
      '`fs` / `fs.promises` module surface',
      '✅',
      "Every own name, descriptor and value type of Node v24.16.0's `fs` and `fs.promises`, both ESM namespaces, no silent `undefined` (`lchmod`/`lchmodSync` read `undefined` as Node on Linux; `FSWatcher` is not exported, as Node). A name Node adds or drops on a bump reds `fs/module-export-list`. Real: `accessSync` (its mode as `access`'s, row `mode`), `exists`, `rmdir`, `cp`, `utimes`/`lutimes`, `fsync`/`fdatasync`/`writev`/`readv` and sync forms, `mkdtempDisposable*`, `_toUnixTimestamp`, `F_OK`…`X_OK`, `FileReadStream`/`FileWriteStream`, `promises.open`; named refusals in the rows below and above",
    ],
    [
      '`Stats.uid` / `gid`, `chown` / `chownSync` / `promises.chown`',
      '⚠️',
      'One owner, the guest login. Retaining its IDs (including -1 and 0xffffffff) follows symlinks, updates ctime and clears setuid and executable setgid on files as on Linux. Changing either ID refuses with `NotImplementedError`. See `fs/chown` and `pnpm-express.spec.ts`.',
    ],
    [
      '`fchown` / `lchown` and their sync forms, `promises.lchown`, `FileHandle.chown`',
      '❌',
      'Named refusals. Only path-based chown following the final link is supported.',
    ],
    [
      '`glob` / `globSync` / `promises.glob`',
      '✅',
      "Node v24.16.0's own `lib/internal/fs/glob.js` with its minimatch 10.2.5, generated from pinned sources (`pnpm check:node-glob-drift`): patterns, `exclude` (patterns or a function), `cwd` (a path or a file URL), `withFileTypes`, `followSymlinks`, order of results, argument errors. The first glob of a program reads `node-glob.js` (58 KB, 15 KB gzipped), a file beside the worker's own; without it the call throws naming the file (ADR-0640). A function replaced on `fs` after the first glob is used, Node keeps the earlier one. Parity `fs/glob-*` (random trees and patterns included), `tests/e2e/fs-glob.spec.ts`, `tests/no-coi/no-coi-node-glob.spec.ts`",
    ],
    [
      '`promises.watch`, `Utf8Stream`',
      '❌',
      "Present, every call throws `NotImplementedError('fs.<name>')`: `promises.watch` iterates Node's own FSEvent handle, which rifty's `fs.watch` has none of (`backlog/runtime-js/fs-filehandle-named-gaps`); `Utf8Stream` (Node's experimental SonicBoom port) not ported (`backlog/runtime-js/fs-filehandle-named-gaps`)",
    ],
  ],
  tests: [
    '`tests/conformance/builtins/fs.test.ts`',
    '`tests/conformance/builtins/fs-realpath-readdir.test.ts`',
    '`tests/conformance/builtins/fs-streams.test.ts`',
    '`tests/conformance/builtins/shared-vfs.test.ts`',
    '`tests/conformance/builtins/fs-watch.test.ts`',
    '`tools/node-parity-runner/cases/fs/*.case.ts`',
  ],
  limitations: [
    '`O_SYNC`, `O_DSYNC` and unsupported numeric flag bits are rejected; the VFS has no reflinks (`COPYFILE_FICLONE_FORCE` is `ENOTSUP`).',
  ],
};
