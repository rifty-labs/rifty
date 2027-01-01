---
area: distribution
status: draft
title: "Each no-COI `node` invocation starts in its own JS realm"
created: 2026-11-18
why: no-COI project-command / runBin processes normally share the toolchain Worker's one realm (ADR-0418 §5), so state one command leaves (guest globals, builtin-module patches, intrinsics, nested state) reaches the next; Node starts every process fresh
user_story: As an agent trying unpdf and then pdfjs-dist in one no-COI session, I want the second `node` to start clean, but today it reuses unpdf's `globalThis.pdfjsWorker` and fails with "API version 6.5.438 does not match the Worker version 6.4.299"
sources: [docs/adr/distribution/0418-no-coi-project-files-and-invocation-commands.md, docs/adr/distribution/0376-no-coi-toolchain-operation-lifecycle-authority.md, docs/adr/runtime-js/0539-serve-no-coi-child-filesystem-calls-through-service-worker.md, docs/public/compat/process.md]
code: [packages/workbench/src/workers/no-coi-project-command.ts, packages/workbench/src/workers/no-coi-owner-core.ts, tests/no-coi/no-coi-shared-realm.spec.ts]
---

## Context

Measured in Chromium against live Node 24.16.0
(`tests/no-coi/no-coi-shared-realm.spec.ts`, declared in compat process.md
"Shared realm across no-COI `node` invocations"): a later `node` sees an
earlier command's configurable globals (an `-e` `var` too), `node:fs` members added
or replaced (`fs.readFile`, through `require` and
`import`), builtin-module state (`events.defaultMaxListeners`; a
`diagnostics_channel` subscriber runs in the later process), `Array.prototype`
additions; `process.env`, `require.cache`, the ESM
registry, properties added to `node:module`, process/stdio listeners and timers
are per invocation. The `-e`/`-p`
`[eval]` bindings are restored at invocation end (PR #408), not by a fresh realm.

2026-12-20 code trace (PR #982 review, not measured): more once-per-process warning latches of
the class compat process.md «Shared realm across no-COI» measures for DEP0170 — DEP0147
(`fs-entry-ops.ts` `rmdirWarned`, keyed by the reused `riftyProcess`), DEP0190
(`child_process-spawn-arguments.ts` `shellArgsWarned`, per realm), and the TTY colour
FORCE_COLOR warning new in PR #982 (`tty-colors.ts`, keyed by process): a later `node` in the
same realm never warns where Node warns in each process.

2026-12-16 (`no-coi-process-state.spec.ts`): each invocation restores own
`process` descriptors, its prototype and `process.chdir`'s prototype. Fresh
stdout/stderr and project-command stdin. In a retained Worker `runBin`
keeps the host input stream across calls. Even after the slot is restored,
ending or destroying that stream persists. An `fs.read(0)` a bin left waiting at `process.exit()`
stays too: in a later `startBin` it takes the next input and its callback runs as that bin's
(PR #1019 review, 2026-12-23: status 9 and output of the first bin; Node 2). Other nested objects can carry
state too. A loss here or a changed
or added non-configurable own global (string or symbol) replaces the Worker
after a successful flush. A failed flush or a `runBin` throw before flush
keeps the unsaved files and the realm for these new cases. The next command
or `runBin` still sees the lock and retires the Worker on successful flush.
ADR-0581 and ADR-0601 losses still retire.
A file locking `__dirname` no longer breaks the next command's eval.
A shared `Object.prototype.value` still breaks the namespace of the next CommonJS
file an `import` names (`module-loader/interop.ts` `defineGetter`: `TypeError: Invalid property
descriptor`); a CommonJS entry has none since #1820.

As on main, an async exit listener with three consecutive `await 0`s can
change `process.cwd` and lock a global after restoration. The next command
observes both (`runtime-js/node-eval-work-queued-at-exit-runs`).

Within one command, a later `node` still sees locked properties and builtin
patches. A frozen process blocks stdin setup. A locked `__dirname` can still
block eval (`runtime-js/node-eval-bindings-assign-not-define`). With two real
npm processes the second can inherit graceful-fs wrappers and signal-exit's
already-emitted flag, skipping exit cleanup. Separate commands retire on
the locked queue/emitter globals. Configurable globals and builtin patches
alone still outlive the command.

2027-01-01 (PR #2279 review; Chromium beside npm 11.21.3, main `a581a2550b` too), an optional
package's `install` script and rifty's installer, which goes on in the script's realm:

| script | npm | rifty |
| --- | --- | --- |
| replaces `JSON.stringify`, exits 1 | both locks its own | `exited 0`, both locks written by the replacement |
| the same, then a gap | the same | the same locks, `failed` with the gap; before #2279 the install was undone |
| `Error.prepareStackTrace = …; Object.freeze(Error)`, then another optional package's `node ok.js` | keeps both | `exited 0`: the second is refused (`no-coi.nodeAfterRetiredRealm`) and leaves without a word |

Run too, main the same: after a program that left a top-level await pending, or that retired slot, a later script
`node x.js || true` forgives the refusal and its package stays unbuilt with no word (after a gap the
refusal ends the script).

Pinned: `tests/no-coi/no-coi-optional-script-gap.spec.ts` (`a global replaced`), its `.fault` (`a retired realm`).

After a guest claimed `require`, a non-extensible `globalThis` stays and
a later `-e` exits 1. The
invocation scope does not retire the `diagnostics_channel` subscriber above
(PR #408 outside finding 6).

(Since ADR-0703 a program here has no `addEventListener` on its global, as in Node: the next
paragraph's program is a `TypeError`.)
2026-11-23, PR #421 external review round 4 (observed by the review, not
reproduced here): a guest listener on the Worker global
(`globalThis.addEventListener('error', …)` in one `project.run` command)
stays alive in later commands — their uncaught errors run it;
`unhandledrejection` listeners the same way (code reading). Same residue class;
the compat row's list does not name Worker-global listeners (this Context's
"listeners are per invocation" means `process`/stdio ones). Code reading
(ADR-0445 2026-11-23 rollback applied): a cancelling listener left by an earlier
command suppresses the browser's Worker error report of a later file entry's
uncaught throw, which then stays nonterminal (ADR-0340) — no report; `beginFatal`
already set `exitCode = 1`, so the final status and whether later timers run
are unprobed. Node v24.16.0 has no such listener at all:
`node -e "globalThis.addEventListener('error', () => {})"` → `TypeError:
globalThis.addEventListener is not a function`, exit 1 — command 1 itself has
no Node counterpart, so if `runtime-js/guest-browser-only-globals` hides the
API (its fork) this residue cannot arise. Open fork, owner: agent — scope
Worker-global listeners per invocation (as `process` listeners already are)
or leave them to this item's fresh-realm Question. Acceptance target: a
`no-coi-shared-realm.spec.ts` row — command 1 adds a logging, cancelling
`error` listener; command 2 `setTimeout(() => { throw new Error('x') })` as a
file → the report and status 1 of command 2 run alone in Node, the listener
never runs. Cancel semantics inside one command:
`runtime-js/guest-unhandledrejection-prevent-default`.

`executeNode` (`no-coi-project-command.ts`) and `runInstalledBin`
(`no-coi-owner-core.ts`) run `runNodeEntry` in place. COI runs each `node`
in its own kernel Worker (ADR-0011). ADR-0418 §5 states no fresh-realm promise;
its "Per-call Worker" alternative was killed by ADR-0376 (shared file
authority). ADR-0539 later gave no-COI native child Workers their own loader,
process and globals over live owner files — only with a controlling rifty
Service Worker (§1, user decision).

Not routes (measured or by construction): restoring `globalThis` own properties
cannot undo builtin-module, prototype, `Symbol.for` or non-configurable
mutations; the toolchain Worker has no DOM for an iframe realm.

2026-11-29 (PR #487, ADR-0581): `Error.prepareStackTrace` / `Error.stackTraceLimit`
are put back after each in-place process (every attribute); one that cannot go
back (a frozen, sealed or non-extensible `Error`) keeps the program's status
and effects and retires the realm (the next command starts fresh). Two shapes
remain: within one shell line (`node a.js && node b.js`) the realm cannot be
replaced between the processes: after a lost slot value (frozen after a change;
deleted, then non-extensible; a non-configurable accessor) the second in-place
`node` is refused, naming the slot and the case (`NotImplementedError('no-coi.nodeAfterRetiredRealm')`,
Node: a fresh process; `no-coi-shared-realm.spec.ts` «refused loudly»); after
only attributes or extensibility lost (`Object.freeze(Error)`; a sealed or
non-configurable but writable slot, whose value goes back alone, review round 4) it runs, as main
did, and sees the frozen `Error` (Node `false Error: next`, rifty
`true Error: next`; «runs, seeing it frozen»); not restored at all and seen by
the next command (review round 3, N4; «Error shapes the restore does not
cover»): `Error.captureStackTrace` replaced (rifty `guestCapture`, Node
`captureStackTrace`), `Error[Symbol.hasInstance]` (`{} instanceof Error` true,
Node false), a new static (`number`, Node `undefined`), a frozen
`Error.prototype` (true, Node false); and the other restored
bindings still fail the command when they cannot go back (probe on main
`41e7d5af3`'s `captureNodeProcessGlobals`: define the five `-e` bindings,
`Object.freeze(globalThis)`, `restore()` → `"require"` → `failed`, exit code
`null`; Node exits 0) — the shape the compat row declares.

2026-12-09 (PR #735, ADR-0594 §7): the shared realm cannot make sure an ended run's code never
runs again, so on no-COI a pending import holds the loop as on `main` — an
unsettled top-level await never ends and one on unref'd work runs on to exit 0, where Node ends
13. A realm per run is that ceiling's kill condition (`runtime-js/no-coi-suspended-evaluation-holds`).

2026-12-28 (`no-coi-dd-trace.spec.ts`, dd-trace 6.32.0): it keeps its tracer in
`globalThis._ddtrace`, so a later program's `init({ url })` is ignored and its traces go to the
first one's agent. With `client.cjs` (no `url`) run before `sent.cjs`, the agent of `sent.cjs`
gets nothing; Node: a trace each.

## Question

owner: user — may every no-COI `node` command require the rifty Service Worker
(a child Worker per invocation over ADR-0539), against ADR-0539 §1 «остальные
функции без SW сохраняются»? Answer → superseding ADR for ADR-0418 §4/§5 and its
"Per-call Worker" line, dated correction in ADR-0376.

Unmeasured before a design (owner: agent): per-invocation Worker boot and
sync-fs latency over XHR→SW; sync stdin (`fs.md` no-COI children ❌
`readFileSync(0)`) for piped commands; Stop and `startBin` semantics in a child;
Chromium `ShadowRealm` availability.
