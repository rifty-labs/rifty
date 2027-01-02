---
area: toolchain-build
status: draft
title: Tests that decide by a fixed wait, with the margin measured for each
created: 2026-12-26
why: a test that looks after N ms reds on a busy runner with no code cause, or stays green over a bug that comes later than N ms; the rows with the least margin are fixed, these are left
sources: [https://github.com/rifty-labs/rifty/pull/1595]
code: [tools/node-parity-runner/cases, tools/node-parity-runner/src/run-in-rifty.ts, tests/browser-unit, tests/no-coi, tests/e2e]
---

## Context

Swept 2026-12-26 on Node v24.16.0, 8 cores. A margin here = how far the window could be cut, or how
busy the machine could be, with the row still green.

- **Parity cases** (186 of 893 use timers): Node and rifty each run with every guest timer ≥ 5 ms
  divided by 2, 5, 10, 20 (Node also 50); then with the event loop blocked for 40 ms at random, about
  40 % of 20 ms ticks ("blocks").
- **Browser rows**: the window divided by 10 and by 40, load about 20.
- Nothing below was red at full length on a quiet machine. Line numbers: `main` at `1d68cb235c`.

P = `tools/node-parity-runner/cases`, B = `tests/browser-unit`, N = `tests/no-coi`, E = `tests/e2e`.

### Can red with no code cause, least margin first

| row | window | measured |
|---|---|---|
| B/`fixtures/receive-message-programs`:290 | 60 ms turn | green at /10 (2 of 2), red at /40: the order "held, then timeout" |
| P/`net/path-socket-flow`:64, P/`fetch/loopback-failures`:45 | | red only at /50, on Node |
| P/`net/path-socket-edges`, "held write" | 160 ms over a 60 ms timer | green in every run with blocks, Node and rifty |
| P/`child_process/ipc-channel-ref`:25 | 250 ms | not cut; green with blocks |
| B/`fixtures/path-sockets/processes.mjs`:60, :181 | 1500 ms, 1000 ms | not cut; the work takes 15 ms, 101 ms |
| B/`fixtures/host-async-keepalive-cases`:491; `message-port-ref-cases`:133, :144; `worker-thread-host-programs`:28, :30; `terminal-signals/held.cjs`:114–122 | | green at /10, /40 not run |
| B/`worker-end-at-process-exit.fault.spec`:292; N/`no-coi-process-exit-status.spec`:556; N/`no-coi-resident-start-failure.spec`:70 | | green at /10, /40 not run |
| B/`fixtures/next-tick-order-programs`:234, :273; `port-owner.mjs`:114; `port-start.mjs`:75; `port-thread.mjs`:75; `http-servers/shutdown.mjs`:10; `process-ends.cjs`:72; `spawn-host-programs`:191, :204 | | green at /40 |
| B/`fetch-loopback.spec`:245, :251; `esbuild-node-surfaces.spec`:14, :29, :73, :89; `file-stdout.spec`:17, :34, :38, :59, :62; `kernel-process-terminal-drain.spec`:28, :142; `runtime-host-worker-error-containment.fault.spec`:63 | | green at /40 |
| N/`no-coi-blocked-owner.spec`:26, :32; N/`fixtures/child-process-programs`:237; B/`fixtures/npm-fallback/scripts`:147; B/`fixtures/npm-fallback/install`:54, :85; B/`terminal-signals.spec`:693 | | read only: margin unknown |
| U/`kernel/worker-terminal-drain.fault`:297 | 50 ms (`closesWithin`) | red once beside 13 test processes (2026-12-28), green in 8 of 8 suites after |

### Close to the in-realm drain cap (1000 ms, `run-in-rifty.ts`)

Whole run in rifty, quiet machine: P/`fs/watch-mode-links` ~620 ms, P/`fs/watchfile-transitions`
~565 ms, P/`child_process/same-realm-tick-owner` ~510 ms (red 2 of 2 in a batch with blocks, 0 of 4
alone). Whether a case may outlast the cap: `parity-in-realm-drain-cap-no-declared-bound.md`.

### Can only hide a bug

The row waits N ms and asserts that nothing came: a slow machine cannot red it, a late event passes
it. E/`fullstack-demo`:256, `hono-api`:149, `m0-boot`:142, `workbench-health-layout`:71,
`owner-editor-write-exec-read`:74, `scm-file-manager`:672; B/`nodemon-session-close-race`:102;
N/`no-coi-process-exit-status`:490, `no-coi-dev-hmr`:1235, `no-coi-agent-network`:45.

### No window, but Node's own order changed with blocks

P/`child_process/same-realm-retirement` (disconnect and exit, 2 of 2 runs),
P/`child_process/public-ipc-advanced-fault` (1 of 2). Unchecked: whether the runner's comparison sees
that order, so whether these can red. The third of the group, `console/colors-eval-print`, did red
(CI run 51878579503: a child's stdout and stderr, two pipes); #1601 fixes it.

### Left beside the rows #2232 and #2246 fixed (#2217, #2241)

Read on `main` `c0e637055e`, 2027-01-01; not run, margin unknown. R = `packages/runtime-js/src/builtins`,
I = `packages/isolate-host/tests`.

| row | waits by the clock for |
|---|---|
| R/`fs-io-turn.fault.test`:67, `oversize` | `quiet(300)`: the callback's message, then asserts it came; not red in #2232's 80 runs under a CPU quota |
| R/`fs-io-turn.fault.test`:88, :107 | 200 × 10 ms polls: the dead responder's request in the ring; then `quiet(500)`, nothing came (hide-only) |
| I/`host-functions-acceptance.test`:768 | 200 × 10 ms: the host function's call, the guest's worker started first |
| I/`host-functions-acceptance.test`:918, :944, :964 | 500 × 10 ms for a pool worker, then kill it: must land before the guest's own `setTimeout(…, 1500)` call, else the row is another case |
| I/`host-functions-acceptance.test`:1017 | 500 × 10 ms: the killed workers' children gone |
| `tests/integration/stdin-ownership.fault.test`:451 | 20 × 5 ms (~100 ms): the child input's `'end'` |
| E/`playground-focus.spec`:87; `tools/landing/render-og-image.mjs`:31 | no clock: a plain `evaluate` of `document.fonts.ready`, the CDP race "Promise was collected" #2246 fixed with `fontsReady` (`tests/e2e/helpers/playground.ts`) |

## Next

A fix removes the wait: the row's last event in its place, Node's answer unchanged, green with
blocks, a product mutant red. The class check for new guest programs is
`test-oracles-guest-timer-distance.md`. Owner: toolchain-build. Trigger: the first of these rows in
flake-sentry, or a PR that edits one.

Dedup: no match in `docs/backlog`, the `ci-throughput-5x` map, `traps.md` or ADR §Declined concepts
(grep `window`, `waitForTimeout`, `drain cap`, `guest timer`, 2026-12-26); the two items linked above
hold the class check and the cap's own question, not these rows.
