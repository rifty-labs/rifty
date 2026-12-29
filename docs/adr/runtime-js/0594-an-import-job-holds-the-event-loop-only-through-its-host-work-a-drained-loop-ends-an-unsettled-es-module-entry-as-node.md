# ADR 0594: An import job holds the event loop only through its host work; a drained loop ends an unsettled ES module entry as Node

Status: Accepted
Date: 2026-12

> TL;DR: an import job refs the loop only around its async load step (the transform); the
> evaluation itself holds nothing, so a drained loop with the entry still evaluating ends the
> program as Node: `Warning: Detected unsettled top-level await …` and status 13 — on hosts that
> can make sure the ended run's code never runs again (not the no-COI shared realm: §6–7).

## Context

`node <file>` v24.16.0: when the loop drains and the entry's evaluation is still pending, Node
prints V8's stalled-TLA report (`GetStalledTopLevelAwaitMessages`: static graph pre-order, a module
suspended in its own body) and ends with 13; a non-zero `process.exitCode` set first wins, without
the warning; `'exit'` listeners see 13 and may change it. A CommonJS entry's never-settling
`import()` just ends 0.

Rifty refed the loop for the whole `import()`/`nodeMainImports` job (ADR-0152 §1). A job suspended
forever held the realm until the host cap (isolate `timeout`, Workbench hang); a job awaiting only
unref'd work (`setTimeout().unref()`, `AbortSignal.timeout`, `timers/promises` `ref:false`) ran it
to completion: exit 0 with effects Node never produces.

## Decision

1. **Hold = host work only.** `cachedTransform` refs around `transformSource` (esbuild's strip:
   the one load step that leaves the microtask queue). `loader.import`, `nodeMainImports`, ESM and
   CJS `dynamicImport` count as pending imports from their start until their promise settles
   (`internal/pending-imports.ts`); the count holds the loop only where §6 keeps `main`'s outcome.
2. **Where the evaluation stalls.** The ESM rewrite wraps each top-level `await` operand in a
   `__tla(site, value)` marker recording the job's last await site (a `for await`: a `{__tla(site);`
   block around the statement and its labels, and its body, never its iterable, whose text V8
   names in `… is not async iterable`); no insertion adds a line: no line moves, a token after one
   on its line moves right by its length — the await's line, its operand's end line, a `for await`'s
   closing line (the stack hook maps the column back since ADR-0636). A shared
   realm (§7) marks no site. `esm-unsettled-report.ts`
   rebuilds V8's walk over the job registry and Node's `FormatErrorMessage` text (line by V8 line
   terminators, UTF-8 caret rules) from the pre-rewrite source.
3. **One pending entry per realm.** `entry-unsettled-await.ts` keeps the entry's report in a
   `Symbol.for` realm slot (several bundles share a realm), cleared when the entry settles and
   forgotten at `runNodeEntry`'s start. `NodeProcessExit.beginNatural` takes it after submitted
   I/O and before `'exit'`: exit code unset or 0 → stderr warning, `exitCode = 13`.
4. **Hosts drain from launch.** A file/bin entry's drain runs alongside its evaluation
   (`drainProgramEntry`; the cap counts from the entry's end): isolate `runToExit`, kernel Worker
   (`runEntryToDrain`, serve lifecycle `drainFromLaunch`), no-COI child, parity runner. The no-COI
   toolchain realm (project command, toolchain bin) keeps `main`'s sequential drain, the entry's
   evaluation first (§7): a drain that ends the run (an `exit()`) while the evaluation is
   suspended would let it resume in a later run (review round 3). `-e` keeps its sequential
   drain; its ESM form drains from launch
   like a file entry (2026-12-23, ADR-0339; the isolate still refuses it); its CommonJS `import()` holds nothing now.
5. **Host work found unheld once the job's hold went** (sweep below) now holds as Node's pool
   request does: zlib one-shot calls until their callback, a `Gzip` stream's final block,
   `fs.createReadStream` over an async VFS (no-COI owner realm on OPFS) from open to end.
6. **Rule: a host reports a run ended only if it can make sure that run's code never runs again.**
   Where it cannot, or cannot tell the loop is drained, rifty keeps `main`'s outcome by running
   `main`'s hold — the same sites, the same lifetime, not a model of it: a pending import (an
   `import()`, the entry) holds the loop from its start until its promise settles
   (`internal/pending-imports.ts`: held iff `(shared || uncounted) && pending > 0`).

   | Host | Run ends with 13 | Why |
   |---|---|---|
   | isolate guest | yes | the isolate is disposed with the run |
   | COI Workbench (kernel Worker) | yes | the Worker is terminated with the process |
   | no-COI child (`no-coi-child-worker`) | yes | its own Worker, terminated with it |
   | parity runner | yes | one realm per run |
   | no-COI resident bin (`startBin`, 2026-12-23) | yes | no program follows it: a failed start closes the Worker (ADR-0377) |
   | no-COI toolchain realm (project command, `runBin`) | no — `main`'s hold (§7); an error, an `exit()` or a signal ends it | shared realm outlives its runs |
   | any host, program that made a `Worker` or a `MessageChannel` (until 2026-12-27 also: started a child process) | no — `main`'s hold | rifty cannot count Node's port listener ref of a split pair (ADR-0447 gap) |

7. **Declared ceilings.**
   - No-COI shared realm (`markSharedRealm()` at owner init): `main`'s hold, `main`'s sequential
     drain, no site markers — `main`'s outcome for every program (no-COI pins equal `main`'s; new
     rows only). Ending a run as Node there let a suspended evaluation resume after the run (review
     rounds 1–3). Kill condition: a realm per run (`distribution/no-coi-node-process-realm`); owner
     `no-coi-suspended-evaluation-holds`. Since 2026-12-28 the end of the process (an uncaught error,
     an `exit(n)`, a signal) ends the run there too, with Node's status: a project command then puts
     up ADR-0651's border (`guestDied`), so what resumes reaches no file, process, port or output of the
     rest of the line, and replaces the realm behind the command; `runBin` replaces it after its
     flush, without the border (a failed flush keeps that realm, and there it would mute the next run).
   - Uncounted port refs: the ADR-0447 Proxy (and `worker_threads.Worker`) mark the realm. Kill
     condition: Node's listener ref counted for a split pair too; owner
     `message-port-listener-holds-esm-await`. A child process marked it until 2026-12-27 (rifty's
     spawn made its channel through the guest constructor; row `tla-unsettled-after-child`).

### Mechanism sweep (`fault-classes.md` §Class-kill)

No new coordination mechanism: the hold is ADR-0152's refcount, the natural ending is the existing
`beginNatural` chokepoint, the realm slot mirrors `nodeEvalLifecycle`. Inventory of host-async work
a guest can await (2026-12-09): fs callbacks/promises/watch/streams, timers, fetch, async wasm,
SubtleCrypto, WebSocket, BroadcastChannel, stdin/IPC ports, workers/children, http (remote and
in-realm) hold; crypto random/dns/readline-without-stdin are microtask-only. Unheld: zlib and the
async-VFS read stream (fixed here); `MessagePort` listeners (ADR-0447 "Listener referencing" gap;
review round 1 measured a same-realm port fed by a native timer and Worker ports with
`worker.unref()` ending 13 where Node and `main` printed: §6); global `CompressionStream` (browser
row `tla-compression-stream`, 32 MiB measured equal on both browser hosts). The pending-import
count of §6–7 is `main`'s per-import ref at its sites, kept as one ADR-0152 ref while it holds: no
new mechanism.

## Consequences

- Isolate, COI and the parity runner: an unsettled entry/dependency TLA, unref'd-only awaits and a
  CJS entry's stalled `import()` end as Node (isolate `esm-files` rows, parity runner, browser-unit
  node-file rows).
- no-COI toolchain realm: `main`'s outcome (§7) — a never-settling await does not end, one on
  unref'd work runs on and exits 0; Node ends 13 (no-COI node-file and shared-realm pinned rows).
  An error, an `exit()` or a signal ends either as Node (`tests/no-coi/no-coi-fatal-end.spec.ts`).
- A TLA only a `'beforeExit'` listener settles goes on, as Node (2026-12-23); on the no-COI toolchain
  realm it does not end (§7).
- A `for await` closed early whose `return()` never settles: Node's caret is at the `for` or at a
  `break`/`throw` directly in the body, rifty's at the loop target
  (`esm-unsettled-tla-for-await-close-position`).
- On the line of a top-level `await`, the line where its operand ends and the closing line of a
  `for await` loop, a stack frame reports a column further right by the marker text before it
  (isolate, COI, parity; no-COI marks nothing); every other line and every line number is `main`'s
  (rows `tla-frame-*`). Ended by ADR-0636: every column is the source's.
- An unref'd timer due within the drain's idle confirmation (≈ a few ms) can still fire
  (`node-eval-unref-timer-fires-during-drain`).
- A program that made a `Worker` or a `MessageChannel` keeps `main`'s outcome
  for an unsettled await (a hang, or run on to exit 0 over unref'd work), Node ends 13
  (`message-port-listener-holds-esm-await`).
- no-COI: a CommonJS callback on a job of the browser's an ended run began (`crypto.subtle`) still
  runs in the shared realm, as on `main` (`no-coi-ended-run-native-timer-continuation`). Its error,
  and one of what `runtime.eval` left, ends no line of the shell (2026-12-28).
