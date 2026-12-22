# ADR 0628: Owner-published shared-memory metadata mirror answers guest metadata reads

Status: Accepted
Date: 2026-12

> TL;DR: with shared memory the Workbench owner publishes its store's metadata (one writer, a seqlocked append log in one SAB); each guest Worker answers `exists`/`stat`/`statOrNull`/`lstat`/`readdir`/`readlink`/`realpath` from it, every other call (and every call it cannot answer exactly) stays on sync-RPC.

## Context

npm/pnpm installs and module resolution are dominated by metadata calls; each is one sync-RPC round trip to the owner (ADR-0011). Contents and all mutations must stay on the owner (`mutationGuard`, `EROFS`, install trust).

Mechanism sweep (`fault-classes.md` §Class-kill): repo has SAB request/reply rings (ADR-0084), no single-writer/many-reader shared state. New mechanism.

## Decision

1. **Log.** `packages/vfs/src/mirror`: one `SharedArrayBuffer` (8 MiB): header `GEN` (even = stable, odd = rewrite), `HEAD`, `STATE` + records `ROOT`/`PUT(kind, path, lstat JSON, link target)`/`DEL(path + subtree)`.
2. **Publisher** (`ShmMirrorPublisher`) wraps the raw store under `OwnerVfsAuthority`, so every store mutation passes it. After each (thrown or not) it reads touched paths + parents (`rm`/`rename`/`cp`: subtrees) back through the view the owner's `fs.*` handlers answer from (`terminalFs`, npm overlay included) and stores `HEAD` before returning: a write is visible to every reader before its RPC returns.
3. **Scope** = active project's container `dirname(projectRoot)` (tree, guest private root: `/tmp`, home, `/usr/local` overlay). `cover` on project open, `resync` after npm image mount (view changed without a mutation), `uncover` first thing on close and on failed open. A mutation of the root or an ancestor republishes. A call republishes the topmost directory it may create (missing from the store above its target; `mkdir`: at it) as a tree, ancestors before descendants: a parent never follows its child in the log, and a virtual overlay parent arrives with the image's children.
4. **Compaction** = full republish in a new generation. Kept only if the tree fills ≤ ½ the log (each compaction is paid for by ½ log of appends); otherwise off.
5. **Client** (`mirrorReads(relay, buffer)`): seqlock read — load `GEN`, copy new bytes, recheck `GEN`; odd/changed/off → that call goes to RPC, no waiting (no `Atomics.wait`). Answers only normalized, `\0`-free paths inside the root; replays the store's walk semantics exactly (miss → nearest entry above: link `ELINK`, file `ENOTDIR`, else `ENOENT`; following call on final link `ELINK`; `readlink` of non-link `EINVAL`; sorted `readdir`). Anything else (`/./`, trailing `/`, outside root, inconsistent log) → RPC, so report paths and error codes/messages equal the RPC path. The root's own listing and a miss with nothing published between it and the root → RPC: a view may show entries under the root that its listing omits (npm overlay: the virtual private root, `lstat`-visible, absent from the container's store listing).
6. **Hosts without shared memory** (no-COI, isolate host, non-isolated page) and trees over ½ log: no mirror or off → unchanged RPC answers, never a throw.

### Trust model

- Owner: publisher held in `OwnerVfsAuthority#fs`; buffer handed to `inheritVfsMirror` (kernel internal entry) at owner start, before any guest code.
- Kernel: `inheritVfsMirror(buffer | null)` — first call per realm wins, no getter; the buffer leaves a realm only inside a spawn spec (`WorkerSpawnSpec.vfsMirror`), like `syncRing`.
- Guest realm: Workbench pre-entry hook (`adoptGuestVfsMirror`) takes it from the spec, locks the kernel setter (also with `null`), keeps it module-local; `node-entry-remote-fs` wraps the relay with `guestMirrorReads`; the client keeps it in `#private` fields. No global, no property path from `globalThis`/`fs`/`process` (test: `guest-vfs-mirror.test.ts`).
- Guest **can**: read through the mirror what it may read over RPC anyway (metadata of its project container); `import()` a rifty chunk and call exported setters (no-op after lock) or `guestMirrorReads` (read-only answers).
- Guest **cannot**, as an ordinary program: obtain the buffer, write metadata other processes read, mutate anything without the owner.
- Declared (needs guest-replaced intrinsics, same bar as `syncRing`): a guest that replaces `Worker.prototype.postMessage` before spawning sees the spawn spec, buffer included (in-realm: `Atomics.load` / `%TypedArray%.prototype.slice` see the client's views on its next read), and could then write fake metadata other Workers of this project read. Contents and mutations stay owner-checked.

## Consequences

- Metadata reads inside the project container cost a local map lookup; first call of a new Worker replays the log (cost ∝ tree, measured per PR).
- Owner pays a read-back per mutation and a republish per compaction.
- Per-Worker memory: an index of the container's tree.
- Owner gone: readers keep the last published state (the store cannot change without the owner).
- Found, not fixed here (backlog `vfs/opfs-sync-rm-root-leaves-listed-orphans`, `vfs/cp-from-root-into-subtree-copies-before-einval`): `OpfsFsSync` `rm('/', {recursive})` leaves the removed names listed; `cpSync('/', <under />)` copies before its EINVAL. The client turns off on a tree it cannot follow until the next generation (RPC answers).
- Follow-ups: content mirror (separate PR).
