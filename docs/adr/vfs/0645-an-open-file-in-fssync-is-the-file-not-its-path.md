# ADR 0645: An open file in FsSync is the file, not its path

Status: Accepted
Date: 2026-12-23

> TL;DR: `FsSync.openFileSync(path)` gives the file itself; `node:fs` descriptors on every host hold it, so they survive a
> rename, an unlink and a replacement, as Node's. A guest's open files live at the owner until a close or the guest's end.

## Context

ADR-0576 left a declared gap: an fd held a path, so after `unlink` or a rename its calls were `ENOENT`, and with
another file at the path they read and **overwrote that file, silently** (the isolate guest alone refused, by an `ino`
check). Node's descriptor is the file it opened: temp files unlinked once opened, atomic replace under a reader
(`write-file-atomic`, `lowdb`), log rotation, `@pnpm/wasm`'s store files renamed under their descriptor all rely on it.

## Decision

1. `FsSync.openFileSync(path): OpenFile`, required of every implementation. An `OpenFile` is the entry itself, a
   directory too: `ino`, `pathSync()` (its path now, `null` once it has none), read/write by range, `truncateSync`,
   `statSync` (`nlink` 0 with no name), `utimes`, `chmodSync`, `syncFile`, `closeSync`. Flags, offset and access mode stay
   in `node:fs`'s fd table (`fs-fd.ts`).
2. Identity by store:

   | store | the open file |
   |---|---|
   | `MemoryFsSync`, `LayeredFsSync` | the tree's node; `writeFileSync` now changes the node in place (bytes handed out before are never written) instead of putting a new one. A node knows its last place, `pathOf` checks it at each step; the store knows its open nodes, weakly, and a removal cuts those inside from the removed tree (they hold nothing else of it) without walking it; a layer marks the directories above it changed |
   | `OpfsFsSync` | its index entry, one object through overwrites and renames; calls go by the entry's current path, persistence included. When an opened entry loses its name its bytes become a node in memory, **never persisted** |
   | `SyncRpcFsSync` | an id in the owner's table for this guest |
   | wrappers (`layeredFile`) | the inner one; path policy and journal judge the path of the moment of the change, the mutation guard the one it has when asked (a rename queued before it named both); a file with no name has no policy, journal entry or publication |

3. Owner side (`fs-fd-handlers.ts`): the table belongs to the guest's attachment (`SyncRpcCallerContext.detached`), so exit,
   kill and `terminate` close what was left open, as a kernel does; another guest's id is refused. `fs.open` replaces the
   `realpath` exchange an open made. A close is no exchange: its id rides on the guest's next `fs.open`, 10 000 at most. Only an open
   makes a handle, so unsent closes are at most the opens made; the owner holds an unlinked file that much longer.
4. `EMFILE` at 524 288 descriptors a process, before the path is touched. Not `ulimit`'s soft 1024: Node raises its soft
   limit to the hard one at start (24.16.0: 5000 opens pass under `ulimit -Sn 1024`; `ulimit -n 200` gives `EMFILE`).

## Consequences

- A file closes with its last holder: the fd, or a running child whose output it is. A program dead of a signal
  (ADR-0651) has no fds; its children's output still goes to theirs.
- As many store calls and exchanges per call as by path before; the isolate guest's `ino` check and its build patch go.
- no-COI: a child's descendants have routes of their own but call the owner as the top child (one caller context), so their
  files close when it ends, not at their own end. What a command left open in the SDK's own realm stays open there, an
  unlinked file's bytes too, until the sandbox ends
  (`runtime-js/no-coi-command-leftover-fds`): its fds are not told from those of `runtime.eval`.
- A same-realm child's fd opened in a promise job has no known owner (`runtime-js/same-realm-child-async-throw-ownership`): it
  closes with the process that holds the realm.
- An unlinked file held open takes memory until its last close, on OPFS too; Node's takes disk.
- `cp` over a file still writes in place, so its fds stay `ENOENT` (`runtime-js/fs-cp-replaced-file-identity`). WASI's
  fds keep their own image (`runtime-wasi/wasi-fd-write-by-range`).
- `FsSync` breaks: every implementation gains the method. `fs.open`/`fs.fdRead`/`fs.fdWrite`/`fs.fd` join the RPC.
- `w` takes the file, then empties it by handle.
- Correction 2026-12-29: a guest's open for writing is one exchange: `fs.openForWrite` looks at the path, creates or
  empties, and takes the file in one turn of the owner, under the guard asked as for the separate calls. The owner does it for a
  plain file or a free name. For the rest (a link, a directory, another refusal before a change) it answers `null`, having changed
  nothing, and the guest's separate calls give today's answer: one walk of links, one order of errors, for one exchange more.
  `EEXIST` and `ENOENT` of an exclusive create are the owner's own answer: left to the separate calls, a lock file let go between
  the refusal and their look was made twice. A refusal after the change began is the program's error, never retried. Through a
  link the steps stay separate (`runtime-js/fs-open-create-in-one-step`). A method of its own: nothing checks that
  an owner and a guest are of one build (stable Worker URLs, a redeploy under an open page), and an older owner's `fs.open` would
  drop the flags, `wx` over a file included; it refuses this one by name.

## Alternatives rejected

- **An inode-keyed store** (path → ino → bytes): the same result through a second index in every store and in the OPFS image;
  the objects the stores have are identities already.
- **The isolate's `ino` check on every host**: turns the silent write into `ENOENT`, the program still fails; an exchange more per call.
- **A synchronous close**: one exchange per close (5000 files: 5000 more) for an answer (`EBADF`) the guest knows itself.
- **Closing by `FinalizationRegistry`**: no moment is promised; the attachment's end is one.
