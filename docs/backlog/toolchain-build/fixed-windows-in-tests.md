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
| P/`http/socket-order`:73 | 60 ms between two steps | `main` `0b522db5e3`, 12–14 busy processes on 8 cores: 9 red of 10; rifty's `'end'` comes behind `resumed`, or the reverse |
| P/`http/socket-bytes`:152 | `setTimeout(40)` over a `connect` | the same load: 6 red of 59; Node's `'timeout'` is ahead of `'connect'` |
| `tests/integration/browser-stream-objects`, "socket edges", `server/send/*/finish:*:timer` | a timer of 0 against the peer's FIN | red 2 times beside a full run, 0 of 10 at that load. Node gives two orders (238 and 2 of 240): a cell is dropped when two Node runs differ, and reds when both gave the rare one |
| P/`http/server-whole-reply-unended`, "a file" | the file's `end()` against the client that leaves | Node alone, 10 at once: `finish, close` 110, `close` 10 of 120; red once in a full run, 0 of 5 alone |
| P/`crypto/password-hashing`:68 | 200 ms over scrypt's ~21 ms | Node red at /10; the case takes ~500 ms of the 1000 ms drain cap |
| P/`http/client-pipeline-closed-response`:23 | | rifty red at /20 |
| P/`http/server-socket-reply`:30 | | rifty red at /20 |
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

## Next

A fix removes the wait: the row's last event in its place, Node's answer unchanged, green with
blocks, a product mutant red. The class check for new guest programs is
`test-oracles-guest-timer-distance.md`. Owner: toolchain-build. Trigger: the first of these rows in
flake-sentry, or a PR that edits one.

Dedup: no match in `docs/backlog`, the `ci-throughput-5x` map, `traps.md` or ADR §Declined concepts
(grep `window`, `waitForTimeout`, `drain cap`, `guest timer`, 2026-12-26); the two items linked above
hold the class check and the cap's own question, not these rows.
