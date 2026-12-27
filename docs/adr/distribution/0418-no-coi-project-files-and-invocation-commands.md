# ADR 0418: No-COI project files and invocation commands

Status: Accepted
Date: 2026-09-10

## Context

PR #331 / issues #325–326 require typed filesystem tools and cancellable method
calls on the existing no-COI Worker. ADR-0131 owns raw FS paths; ADR-0375/0376
own Worker composition/admission; ADR-0377 owns replacement and recovery.
Original scope and user answer: docs/backlog/distribution/reference/issues325-326-refine-evidence.md.
Reference/RED: docs/backlog/distribution/reference/pr-331-implementation-evidence.md.

## Decision

1. Extend RuntimeFs with readdir/stat/mkdir/rename/rm/flush. Preserve root anchoring,
   auto-parent writeFile and its Promise<void>. New mutation/barrier receipts
   carry applied yes and persistence memory/flushed. Failure effects distinguish
   no/yes/unknown application and failed/unknown persistence. A flush checks
   PersistFailureReport.total; no reply is proof of no effect.
2. ToolchainSandbox.project({root, readonlyPaths?, allowedCommands?}) binds an
   immutable file/command configuration. Relative file paths/cwd anchor at root;
   absolute paths retain their VFS meaning. Calls default cwd root and env {}.
   Root is a path origin, not a filesystem jail. This is project configuration, not a persistent Shell instance.
   project.fs uses the same operations; readonly applies to ordinary guest FS,
   builtin mutations and redirections, including destructive protected ancestors.
3. project.run(command, {cwd?, env?}) returns an invocation handle: onOutput,
   completion and stop. Completion carries status exited/cancelled/failed,
   exitCode or null, stdout/stderr, effects, Worker retained/replaced/terminated,
   and error on failure. Stream frames carry the existing request id. Install,
   project FS and commands share the existing Worker busy slot; no queue.
4. Existing Shell interprets each call. Its actual command-dispatch seam enforces
   allowedCommands; every bare background operator is rejected before launch.
   Installed bins, node and npm run reuse existing interpreter/Node entry code.
   No background-job admission is offered. Existing unsupported syntax stays loud.
5. Stop signals the active handler, retaining ownership through real handler,
   drain and checked flush settlement. Host fallback after one second of an
   admitted stopped invocation physically terminates the Worker and uses the
   existing restart owner. Completion reports replacement and unknown effects;
   recovery failure reports terminated. No replay, rollback, fresh-realm-per-call
   or hostile-JS containment promise. Memory recovery retains existing snapshot
   limits; filesystem receipts must not leave stale rename/remove snapshot entries.
6. Console eval prints expression values and returns value undefined. It does not
   gain structured evaluation or Stop. During an owned command, eval/raw FS cannot
   enter its active command policy/output context. Existing resident-concurrency rejection
   remains in force.

## Mechanism sweep and alternatives

- Keep existing Worker request ids, busy admission, realm transition guard and
  Sandbox restart; widen their coverage. No second scheduler or transport retry.
- Per-call Worker: killed by ADR-0376 and the required shared file authority;
  native busy-Worker probe proves a new realm is necessary only on forced Stop.
- Host-only filtering plus Shell mutationGuard: killed by the ordinary Node
  write scenario; node:fs resolves syncMirror directly. One permanent FsSync policy view
  wraps the existing install-claim mirror before loaders/adapters capture it.
- Full Workbench facade: killed by no-COI topology (ADR-0375/0377).
- Signal then immediate terminal result: killed by pending handler/flush Stop
  scenario. Existing awaitAbortSettlement plus physical replacement owns the edge.

- Per-call virtual root/syncMirror replacement: rejected at PICKUP. Existing
  esbuild runtime captures physical FsSync/cwd and refuses a second start
  (runtime-adapters.ts:108, generated/esbuild-runtime.js:1960). Keeping the same
  physical paths and mirror preserves the adapter authority and Node ancestor
  lookup. This changes our proposed carrier, not the accepted user scenario.

- Toolchain handshake advances to v5 (v4 = main's project-less snapshot/open protocol): older Workers cannot certify the new
  project/command protocol. Console eval success is typed value undefined.
- Reuse the existing timer-id registry to clear a completed Node invocation's
  leftover unref timers. Referenced work drains first; older timers survive;
  an unsettled drain keeps ownership until physical Worker termination.

## Consequences

Public types expand additively. Raw FS remains the trusted host control plane;
project policy constrains ordinary operations, not malicious guest globals.
Finite operations preserve filesystem effects; killed memory realms may lose
unacknowledged effects. Errors and completion expose this uncertainty.

## Corrections

- 2026-11-18 — §5's no-fresh-realm line, made specific (PR #408): rifty's own
  scaffolding under Node's `[eval]` names (`require`, `module`, `exports`,
  `__filename`, `__dirname`; Node `runScriptInContext`) does not reach a later
  guest process of a project command. `executeNode` opens
  `captureNodeProcessGlobals` before guest code: the console `require` mirror is
  hidden from every project-command `node`; an eval's bindings are snapshotted
  and restored once the process ends, so a guest value under one survives; when
  the realm cannot be returned (a non-configurable binding, a non-extensible
  `globalThis` while the mirror is hidden) the command fails and the Worker is
  replaced. `runBin` still exposes the console mirror. The rest of the realm
  stays shared and is declared: compat process.md "Shared realm across no-COI
  `node` invocations". A realm per invocation: draft
  `backlog/distribution/no-coi-node-process-realm`.
- 2026-12-20 — §1/§2 gain caller abort (#634): every `RuntimeFs` method (raw
  `sandbox.fs`, `project.fs`, `runtime.fs`) takes an optional `signal`. Abort
  stops the caller's wait only: an aborted signal rejects before anything is
  sent; a project call reads the signal again at the send, after its toolchain
  wait, so an abort in the same tick sends nothing (send order stays call
  order); abort while the Worker holds the op rejects at once (a `restart()`
  in the few microtasks before that unsent op settles still counts it in
  `unflushedWrites`, as an unaborted call in flight: safe side, exact once
  settled). Rejection is
  Node's `AbortError` (`code` `ABORT_ERR`, `cause` the signal's reason; Node
  v24.16.0 `fs.promises.readFile`). The op sent runs to its end in the Worker
  (a started host op completes, as ADR-0568 §5): a mutation may be applied and
  persisted after its caller's abort. Its reply settles recovery state, unacknowledged-write
  tracking and `unflushedWrites` as if nobody aborted, then is dropped. The busy
  slot (§3) stays held until the op ends, so a project or `sandbox.toolchain`
  call right after an abort may reject `SandboxToolchainBusyError`. No cancel frame, no queue: a sync
  apply plus its flush has no safe point to stop at, and Stop (§5) already owns
  the only op that has one. Abort is not undo: a host that needs a known state
  reads it back (`stat`/`readFile`) or `flush()`es. The call listens on the
  signal itself (`AbortSignal.any` is above the Chrome 108 floor, ADR-0469) and
  reads `signal.aborted` again when the op settles, as Node polls it: an earlier
  `abort` listener calling `stopImmediatePropagation()`, or a signal-shaped
  value (Node accepts it; only polled, its methods never called; a real
  `AbortSignal` of any realm is subscribed, by WebIDL brand), only delays
  the `AbortError` to the op's end; an aborted call never resolves. A throw
  from reading a signal-shaped value rejects the call, as Node. A non-signal
  rejects Node's `ERR_INVALID_ARG_TYPE`, built page-side without io (packed SDK
  page bound): a value without `constructor` reads `Received [Object]`
  (`[Array]` for an array), not Node's `inspect(value, { depth: -1 })`. Options follow Node:
  `signal: undefined` is no signal; `null`, `{}` or `{ encoding: null }` read
  bytes.
- 2026-12-24 — §5: Stop is `process.kill(pid, 'SIGINT')`. No listener: Node's default action, the
  process ends there with 130; one that heard it has the status it ends with (was: it drained on, and a server cost its Worker after a second, in
  memory storage with every file). Its ports, binds and children end in place, told by a snapshot of the realm before it (the
  page's own servers stay); a pending import/fetch or an open request retires the realm after the flush (ADR-0581's path). A program that outlives Stop:
  the Worker answers each stop frame, the host's second one (`force`) makes it save the files and
  settle the command, then it is replaced (bounds: 1 s to answer, 30 s to save, as `restart()`).
  A Worker that does not answer is stuck in synchronous code: nothing in the realm can read its
  memory storage, so its program's own writes go; an image at each command's start would cost every
  command a copy of the tree. The host records its own memory writes from the first one.
- 2026-12-27 — §3, §6: raw FS (`sandbox.fs`, `runtime.writeFile`) and `project.fs` go on beside a
  project command. The preview of `npm run dev` (ADR-0694) is of no use to a page that cannot edit
  its files. §6 kept them out of the command's policy and receipt; they have their own now, a second
  view of the same store: the command's `readonlyPaths` and `effects` never see them, `project.fs`
  is held to its own project's `readonlyPaths`. The module cache is not dropped amid a command (Node:
  an edit leaves `require.cache`), its end drops it. Eval, `startBin`, a second command and
  install/open/restore stay busy; a Worker being given up after a Stop refuses files too.
  An install amid which the page writes: the names asked for go into the edited `package.json`; what
  else the page put there stays (npm writes its own copy over it: compat); a changed identity is not
  claimed (existing drift rule). Persistence is the storage's, not a call's, as before: a page's
  write the storage refuses fails the running command's receipt too.
  A forced Stop in memory: the Worker answers each file call with the path it acted on, links
  followed, and the host's image takes it there. The host resolved links by the image before, so
  after a program changed a link or put a directory where a file was, the page's write came back over
  another file, or the image did not restore and the sandbox was lost.
  `flush()` no longer tells a running command by its `busy`: a host that gives a namespace away
  (README recipe, ADR-0428) keeps its commands by `isBusy`, as its installs and `runBin`s.
  `restart()` and `stopResident()` amid a command flush first, as beside a resident; they still
  report `unflushedWrites: true`.
