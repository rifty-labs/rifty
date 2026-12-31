# ADR 0697: Before its final flush the no-COI Worker's program dies in place

Status: Accepted
Date: 2026-12-27

> TL;DR: the page's probe before the final flush of `restart()`, `stopResident()` and `dispose()` is a stop:
> in its turn nothing but fs answers and `ports` reaches the page and the owner's program's ports end; the program dies,
> as a dead child realm's does, at the first check (a host timer) that finds no fs request in flight (what it began
> lands), and the store takes no new write. Then the barrier, then the answer, then terminate. Since
> 2026-12-29 its run past the stop is bounded, and the last flush may end the Worker: Corrections.

## Context

ADR-0377 (corrections 2026-12-24/26/27): the page flushes the old Worker, then terminates it. One realm
runs the guest and holds its unflushed writes; from the flush's snapshot to terminate the guest ran on.
Measured 2026-12-27, Chromium, real OPFS, owner realm: fast storage, call to let go 2–15 ms, 0–2 timer
turns of a writer lost; a slow replica (2 s a segment write) ~3.65 s, ~870 turns ran, 472–480 lost,
`unflushedWrites: false` 20/20; another realm's request loop lost its last 2–4 answered writes, 12/12.
Within the wait the old resident answered other realms and held its port (backlog
`flush-wait-serves-sibling-realms`). Pausing is no use: terminate always follows.

## Decision

1. Protocol: an fs op `stop` (`FsRequest`), in the fs lane, FIFO after earlier fs requests. Busy during an op
   that owns the realm, as the stat probe was. Its answer is the liveness probe (1 s from the call), then
   `flush` (30 s total), which the owner answers only past the program's death: one total bound for the
   wait and the flush, the page's; past it the page terminates, `unflushedWrites: true` ("either bound runs
   out"). A runtime Worker with no stop of its own (the generic one) refuses it: unflushed. The owner takes
   it before its program installs too: that program serves nothing, and dies with the wait. Busy in a
   start-bin launch, as the stat probe was. Beside a project command (ADR-0418 2026-12-27: fs works
   then, the flush keeps what the command wrote, the report is `true`) the stop is a liveness answer only:
   nothing is closed, nothing dies; a death there would cut the command, and a wait would follow its
   writes.
2. The owner (`no-coi-owner-stop.ts`), in the turn that takes it:
   - only `fs-result` reaches the page: a result the death settles would lie (a run reads the exit signal
     as 0); those calls reject `WorkerTerminated` at the end, as on main; output stops. And the ports it
     has open (ADR-0706, posted through the page's post bound before the filter): they are true, and so
     the page hears `[]` (bar a child process's) within the wait, not at its end, and a port the program
     opens in the wait, then `[]` again at its death;
   - a child's fs request gets no answer: no ordinary error into a live realm (#1090); the child waits in
     it until the realm ends (nested Workers end with it, ADR-0548), or, a page busy past the 30 s total
     bound, gets the Service Worker relay's failure 30 s into it (`child filesystem transport failed
     (504); mutation outcome unknown`);
   - the net ends every port, claim, path and connection the realm has open then (what the program opens
     in the wait itself lives until its death: below) and lets the realm's lock go
     (`leaveRealm()`, called, not a hook): without a table of ports a peer tells the end of a connection by
     that lock alone;
   - the Worker no longer closes itself (its program's end, `exited` once its port went, or its
     `self.close()`): the page's flush may come late, the page terminates it after.

   Then, at the first check (a host timer task, its microtasks and ticks done) that finds no fs request of its
   own in the pool (`untilNoIoRequest`; async `zlib` steps are in it too, over the set `completeSubmittedIo` joins at an exit; a transferred
   stream's port held until it closes is a wait, not a request): a chain it began (a stream, a pipeline, a
   `FileHandle`, writes in a row) lands whole; its timers run meanwhile; a child's requests are not counted
   (they get no answer). One that never pauses is ended by the page's bound. Then, in one turn:
   - the store is sealed at its one door: `OpfsFsSync.closeAll()` (existing, unused in prod until now);
     every mutation's first line asks it (`EPERM`). The drain, HEAD commit and `flush` do not
     go through it: `commit()` asks only the writer guard, released after the settled barrier;
   - the program dies, as a child realm's at its death (ADR-0651): the mirror unwinds every fs call with
     the exit signal (the store's `flush` stays); the net ends again what it bound in the wait;
     `guestDied()` last: its timers, immediates
     and stdin stop, its egress and `listen` unwind; its children's input and IPC end (ADR-0651's dead
     parent, now also for the owner's child, whose handle is the kernel's same-realm kind: its Worker runs
     apart): the child hears one `disconnect`, as Node's child of a killed parent, and the handle is
     disconnected, so the dead program's `send`/`disconnect` deliver nothing. A program that installs
     after the death dies as it installs.
3. rifty's own channels refuse one opened after a death (`hostChannel`), in every realm. That
   class's old premise, one opened later "takes a timer to be of use", is false without a table of ports: a loopback
   request sends its frame without one (measured, no-COI owner: a dead program's `fetch` reached another
   sandbox). The terminal's dead parent sends nothing that way without the guard too (`wakes.cjs`).
4. The owner registers none of the at-death hooks a child realm has (`atGuestDeath(leaveRealm)`,
   `givePortsUpAtDeath`, the mirror's from `installRemoteSyncFs`); its fs paths ask no guard of their own
   but `fs-fd` and `fs-stdio`. The mirror and the store's door are its whole fs border. The realm's own work (flush, drain,
   commit, heal, the page's RPC) never asks.

Mechanism sweep: no new coordination mechanism. Guest death is ADR-0651's; the seal is the store's
`closeAll`; the stop rides the fs lane's order and busy rule.

## Consequences

- Rows: `tests/no-coi/sdk-stop-guest.fault.spec.ts`, the "wait:" rows of `sdk-dispose-flush.fault.spec.ts`.
- The inputs open at the stop close at once; what the program opens in the wait itself (a port) lives until
  its death and is served, as on main for the whole flush (backlog `flush-wait-serves-sibling-realms`: one
  state "past the stop no serving", with the children's).
- Within the wait the program is alive, as on main for the whole flush: its timers run, it may send or
  `listen` (served, told in `ports`, ended at the death), spawn (the child starts); its own exit or throw ends it as
  Node's (`'exit'` runs). Unheard: its output never reaches the page, and a child that asks the fs waits
  unanswered (main: both go on). A `runBin` that ends in the wait rejects `WorkerTerminated` (its result is
  filtered as any; its writes are saved; main, slow storage: `{ exitCode: 0 }`). The wait is its fs
  chain's length; a resident at rest (stdin, `fs.watch`, a poll, a logger) is not waited for.
- Child-process realms are not ended at the stop: until terminate they serve the origin's other realms,
  send (loopback and outside) and bind (declared row; backlog `flush-wait-serves-sibling-realms`), a forked
  one too (its IPC ended, its server holds it). Their writes land nothing past it.
- A guest's loop of host promises (digests back to back) holds the stop's message until it yields: the stop
  is when the Worker takes it; what ran before it is flushed.
- The owner's hooks are close, abort and end calls that do not throw; the net's end runs before
  `guestDied()`, not as a hook. One that throws at the stop: the stop answers its error; at the death: the
  flush does. Either way unflushed, terminated.
- Two rows whose premise was the guest's own loop or timer holding the flush moved to the host clock at the
  native OPFS boundary, same assertions.
- What would remove this use of the border: the program in a realm apart from the store's; the page would
  then terminate the program's at the stop and flush the store's. ADR-0651's removal (direct fds) does not.

## Alternatives

- Seal only, no death: timers and egress go on (a `fetch` reached another sandbox), a `listen` binds.
- Die in the stop's own turn (this ADR's first form; the PR review's F1): a chain the program began is cut
  where the stop finds it, `unflushedWrites: false` (fast storage: a `pipeline` 65 600 of 400 000 bytes).
- Join only the submitted calls, as an exit does: a stream's next write is not submitted yet, its file stays
  empty.
- Report `true` whenever code may run: every resident restart dirty.
- End child realms at the stop too: not here, ADR-0548's retention is to be measured first (backlog
  `flush-wait-serves-sibling-realms`).

## Corrections (active)

- 2026-12-29 (the owner's decision) — **the wait of §2 is at most 1 s.** The program is given
  `RESTART_LIVENESS_TIMEOUT_MS`, sent in the `stop` (`within`) and read once, in `stopOwner`; counted on the
  Worker's host clock from the turn that takes the stop, once for the whole wait, not per fs call. Quiet
  before it → as §2. Still an fs call in flight then → the same death where it stands: the store sealed, the
  program dead, the flush after it saves what it had written, and its answer is that error:
  `unflushedWrites: true`. The page's bounds are unchanged (1 s to answer the stop, 30 s in total, both from
  the call). Before: only the 30 s ended a program that never pauses, and `restart()` took them all. The
  price: a chain with more than 1 s of calls left is cut, and reported. Slow storage lengthens none: a call
  is answered from the realm's memory, `fsync` too (ADR-0576, note 2026-12-26).
- 2026-12-29 — **one order of the end, with ADR-0377's last flush (its correction 2026-12-28).** The page sends
  `stop` → the inputs close → the program dies, at its quiet point or its bound → the store is sealed → the
  page's last flush (`last`) lands or fails → the Worker frees its writer lock, answers `ended` and ends its
  realm (the native `close`, bound at load, not the program's). The page's `terminate()` follows every
  outcome; it is what ends the Worker only where no `ended` came. §2's "the Worker no longer closes itself"
  is of the program's end and `close()`: neither ends it past the stop.

  | Case | Ends the Worker |
  |---|---|
  | the last flush landed or failed, no native I/O under way | itself, with the answer |
  | native I/O under way at the answer | the page; the lock stays until then |
  | no answer in 1 s (stuck), the stop refused (a start-bin launch), 30 s over | the page |
  | beside a project command (nothing dies, no seal) | as the first two rows; the command ends with it |
  | past the stop, the program's own end or `close()` | not that: the rows above |
  | memory storage, crashed | the page, at once (no stop, no flush) |

  Dead and sealed, nothing adds a write, yet one may still be under way at the answer: an op the disk never
  settles is reported failed after the vfs's 30 s from its own start (ADR-0358), maybe before the page's 30 s
  from the call. The flush then answers a failure with that op pending: no `ended`. Beside a command its
  program may write in the turn of the answer.

  The bound expiring with a native write of the program's under way cuts the program, never that write: a
  call whose turn came is in the store, the disk's part is the store's own (one whose turn did not come is
  refused with the program). The seal refuses new mutations
  only; the flush behind it waits that write like any other. It lands → its bytes are on disk, the answer (the
  bound's error, `true`) carries `ended`, and the next Worker finds the lock free. It never settles → as
  above: no `ended`, the page terminates at the vfs's report or its own 30 s, and until the browser has ended
  the thread the next Worker hears `waiting-for-storage-writer`. It then opens the last committed HEAD: a
  batch cut before its HEAD is not there at all, never in part.
- 2026-12-29 (delta review) — **past the death the way stop → seal → flush → answer does not wait on the
  globals a dead program replaced.** Its scheduler ends with it, and a global it replaced may run on that scheduler:
  bluebird as `Promise` hung the flush to the 30 s total. The drain, the codec, the replica store, `turns.ts`
  and the stop keep the realm's `Promise`, timers, `queueMicrotask`, `MessageChannel`, `performance.now` and
  digest from their load; `await` is the engine's. Left, read at the call: `Promise`'s own methods (`all`, `race`, …)
  and members of prototypes. Two measured:
  `Promise.prototype.then` (the combinators and an async function's returned promise call it too) put on the
  program's own scheduler, and a `MessagePort.prototype.onmessage` that does nothing, hang the flush to the 30 s
  total: `true`, the writes lost. No package known does either (backlog
  `post-guest-paths-use-replaceable-intrinsics`). What the path still reads at the call is synchronous
  (`JSON`, `Map`, `Uint8Array`, …): replaced, it fails the flush at once, dead program or alive (backlog
  `post-guest-paths-use-replaceable-intrinsics`).
- 2026-12-29 (delta review) — **beside a command the report is `true` by the page's count, read once at the
  call.** §1's "the report is `true`" held only while the command still ran at the answer: over by then, an
  `eval` beside it wrote on unsealed and the report was `false`. The page's count is the authority (from
  `project.run` to its outcome); none starts past the call. Not prevented: backlog
  `restart-loses-writes-after-flush-answer`, narrowed to this.
- 2026-12-29 (delta review) — §2's "only `fs-result`" was too narrow: an answer to the page's own `project.fs`
  call (`toolchain-result` of `project-fs`) passes too; without it a landed write rejected `WorkerTerminated`.
  A run's, an install's, an eval's result still does not: the death can make it.
- §2's "its timers stop" is of a program: in a realm that ran only evals they go on (the realm has no
  program that exits), and what they do outward is refused all the same: the mirror, the net, the store.
- 2026-12-29 (with ADR-0737) — a child asks by two ways now, the Service Worker or its reply file. The stop is
  where they meet (`answerNoCoiChild`): past it a question by either is not run and gets no answer; what fails it
  30 s in, where the owner still lives, is the relay's clock or the child's own.
