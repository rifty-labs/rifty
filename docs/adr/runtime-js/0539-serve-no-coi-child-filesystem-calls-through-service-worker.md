# ADR 0539: Serve no-COI child filesystem calls through Service Worker

Status: Accepted
Date: 2026-10-20

## Context

SAB is unavailable; a native child Worker cannot synchronously wait on a
MessagePort. A filesystem snapshot loses Node's live shared-store semantics.
Chromium 148 spike proves synchronous XHR → SW → controlled Window → VFS owner
without COI: `docs/backlog/runtime-js/reference/no-coi-child-processes-spike.mjs`.

## Decision

1. User accepted: «child_processes требуют SW; остальные функции без SW сохраняются».
   No-COI Node children require a controlling rifty SW; missing bridge is
   `NotImplementedError('child_process.spawn.service-worker')`. Other no-SW
   SDK operations retain their behavior. This supersedes the no-COI toolchain
   same-realm fallback only; COI routing is unchanged.
2. Native Worker owns the child's module loader, process and globals. Existing
   Node runtime and FsSync RPC semantics remain the authority. Kernel dispatcher
   exposes transport-independent dispatch; SAB and SW invoke the same handlers.
3. SW forwards opaque binary RPC frames to the explicit Window client and
   sandbox token. One transferred reply port per request; no SW routing table,
   retry, snapshot or new VFS. Window forwards to the live owner. A dead route
   fails loudly; a timeout never claims a mutation was not applied.
4. Child async stdio and terminal frames share one private ordered output/control
   port; stdin has its own port. ProcessManager retains PID/exit/kill ownership.
   No SAB output counter is carried into this transport. Handler producers publish
   completion through `ProcessIO.complete(code)`, the existing manager transition.
   Physical child routes reuse kernel federation for nested PID/control identity;
   the live owner binds each route token to its existing caller context. Process
   and readable-pipe references are independent, as Node's `unref` requires.
   Outgoing port forwarding exists before the child is returned; send/disconnect
   share the same microtask order. Incoming IPC uses the existing ProcessHandle
   events, distinguishing child disconnect from a parent request.
   Node 24.16.0 emits exit but omits close after parent disconnect; the shared
   ChildProcess preserves that observed behavior (`parent-disconnect-close` parity).
5. The Workbench no-COI Worker entry selects owner/child bootstrap. SDK retains
   bridge ownership through restart/disposal. File operations use the owner's
   current project policy and ordinary persistence/flush path.
   Invocation teardown applies the kernel's existing descendant-retirement policy,
   so an idle unref'd service cannot mutate the next reused invocation.
   Child publishes readiness after installing its init listener; parent transfers
   init/ports only then. Dynamic host imports can yield before listener installation.

6. No-COI installed esbuild uses the untouched esbuild-wasm Node entry, selected
   by the existing toolchain-realm marker; COI retains its registry runtime slot.
   Registry `./runtime/common` exposes ordinary preparation without importing the
   COI generated client. Exact installation admission remains unchanged.
   This supersedes ADR-0384/0226 bundled-client startup for no-COI only, per the
   explicit user decision; their COI behavior remains.
   No-COI saved-tree execution needs no legacy lock-derived adapter binding
   (ADR-0420); malformed lockfiles remain untouched and do not prevent upstream
   execution. Snapshot validation and explicit install rules remain unchanged.

## Consequences

- Upstream Node helpers can load unmodified packages and share live files.
- SW control is a deployment prerequisite only for these children; no new URL
  configuration or COOP/COEP requirement.
- Child filesystem calls wait while the owner executes synchronous guest code.
- Native Worker/SW failure is loud at tier works; no retry/durability inference.
- Snapshot mirror rejected (live FS); OPFS mailbox rejected (storage dependency
  and polling); QuickJS rejected (new guest-engine/WASM semantics). Independent
  premise critic checked these alternatives before the user's SW decision.

## Amendment 2026-12-20 — scope narrower than the page (#914)

- SDK `serviceWorkerScope` (toolchain mode only; Workbench unchanged) registers
  the SW at that scope. Default stays `/` with the controller path above.
- Set: the bridge talks to `registration.active` (read live, so an SW update is
  followed), not the page's controller. A SW intercepts a Worker by the Worker's
  URL, not the page's: `toolchain.workerUrl` must lie inside the scope, else the
  bridge is not opened and children keep the refusal. No URL rewriting.
- Preview needs the page controlled (READY goes to its controller) and the
  `/preview/<port>/` navigation intercepted (matched by its own URL): unless the
  scope holds both, `startBin` throws
  `NotImplementedError('sandbox.preview.service-worker-scope')` and
  `toolchain.dev-hmr` reports it (backlog `service-worker/sdk-preview-narrow-scope`).
- The SW marks every answer of the route (`Rifty-Sync-Fs` header) and says so
  in the endpoint it hands out (`answers=marked`). Unmarked = never reached it
  (unregistered, engine not intercepting; the host's server, proxy or page
  fallback answered, any status): `child_process.spawn.service-worker`. Marked
  non-200 keeps "outcome unknown". An endpoint without `answers=marked` comes
  from an older SW still active after an upgrade (published 0.12.0): main's
  rule, non-200 = "outcome unknown". A network error stays a transport error:
  the SW may have run the request.
- Supersedes "no new URL configuration" in Consequences for this option.
- Probe (Chromium 148, WebKit 26.4, Playwright Firefox 150), page outside the
  scope: in-scope Workers (window-spawned, nested, already running and claimed)
  are intercepted and `clients.get` reaches the uncontrolled window; out-of-scope
  Workers are not, even nested under an intercepted one. Firefox intercepted only
  the claimed Worker in the probe, yet ran the real narrow-scope children of
  `no-coi-child-processes.spec.ts` in a local run; no Firefox support claim.

## Clarification 2026-12-27 — esbuild's synchronous calls (§6)

- §6 stands: the entry is esbuild-wasm's own, its bytes untouched, no client of rifty's. `transformSync`,
  `formatMessagesSync` and `analyzeMetafileSync` go upstream's own second way, `execFileSync` of `bin/esbuild --service`
  (`ESBUILD_WORKER_THREADS=0`, set only while the module loads; a value the program set stays its choice).
- That start is made in place (`tools/shadow-registry/src/internal/esbuild-in-place.ts`): upstream's `wasm_exec.js` and
  `esbuild.wasm`, with its arguments and input. The run has its whole input at once; with `fs` calls that answer at once Go
  reaches its exit inside one call, so nothing waits. The first way needs `SharedArrayBuffer`, absent without COI.
- Only the start upstream is known to make, only while its call runs. Another start, a `wasm_exec.js` without `Go`, a run with
  no exit: `NotImplementedError('esbuild.<name>')` naming the version. `buildSync` keeps `child_process.execFileSync`'s refusal,
  and so do upstream's own exports, which a plugin gets as `build.esbuild`: only the package's exports are wrapped.
- Go's async `run` holds its instance (42 MB) until the caller's turn ends, and a chain of `require`s is one turn: the
  references are cut after the exit.
- Rejected: `execFileSync` in general. The program shares the Worker that serves its child's files (ADR-0418 §5), so it would
  block its own answer (`backlog/distribution/no-coi-node-process-realm`).
- 2026-12-29: the command is open: `bin/esbuild` starts the same untouched package's own `bin/esbuild` as a child process (it patches `fs` and
  `globalThis`, which programs of the page share); the refusal `esbuild.cli` is gone.

## Amendment 2026-12-29 — the answers come by a private file (ADR-0737)

- The user's decision of 2026-12-29: a child gets its owner's answers by a file in the origin's OPFS where the
  browser has `readwrite-unsafe` handles; §3's way through the Service Worker stays for where it has not. Replaces
  «OPFS mailbox rejected (storage dependency and polling)» in Consequences.
- Unchanged: a child needs a rifty Service Worker (§1), one owner, live files, no retry, an error whose
  outcome is unknown.
