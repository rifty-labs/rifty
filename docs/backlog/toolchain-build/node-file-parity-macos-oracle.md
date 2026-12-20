---
area: toolchain-build
status: draft
title: Linux-only fs facts are recorded as Node's in node-file parity, so its fs rows are red on a macOS dev machine
created: 2026-12-20
why: 'Rows pinned `"node"` (rifty follows Linux) and recorded `nodeStdout` lines hold only where live Node runs on Linux; on macOS/APFS live Node prints other facts, so every local run there is red on main and a local red says nothing about the diff under test'
sources: ['PR #973 review, local runs 2026-12-20', docs/backlog/toolchain-build/node-file-pinned-rows-unchecked-node-side.md, docs/public/compat/fs.md, docs/backlog/npm-client/esbuild-upstream-twin-tty-oracle-npx-spinner.md]
code: [tests/browser-unit/node-file-parity.spec.ts, tests/browser-unit/fixtures/node-file-programs.ts, tests/browser-unit/fixtures/node-file-pins.json, packages/isolate-host/tests/fs-fd-write-cp.test.ts]
---

## Context

Finding, macOS (Darwin 25.6, APFS), red identically on main `069f4a108` and on
PR #973's branch:
`RIFTY_PLAYGROUND_PORT=<free> npx playwright test --config playwright.browser-unit.config.ts tests/browser-unit/node-file-parity.spec.ts -g "page 2 of"`
(only page 2 of 6 run, so "at least"):

- `fs-fd-append-positional-write` (COI pin `"node"`): live Node writes at the
  given position on an `O_APPEND` fd (`0 ["ab",2,"XYcd",...]`); rifty appends
  (`0 ["ab",2,"abcdXY",...]`), as `docs/public/compat/fs.md` declares (Node
  v24.16.0 on Linux).
- `fs-cp-identity`: the live-Node-vs-recorded-line check
  (`node-file-programs.ts` `nodeFileVerdict`) fails: live Node prints
  `copyFileSync same ino new birthtime NEW`, the record says `same birthtime`.
  rifty is not in this check.

The same two programs fail on macOS in
`npx vitest run packages/isolate-host/tests/fs-fd-write-cp.test.ts` (2 failed,
final-check reviewer). Not run: the no-COI twin `tests/no-coi/node-file-parity.spec.ts`
(same pins), `tools/node-parity-runner/cases/fs/fd-append-positional-write.case.ts`.
CI (Linux) carries these rows green on main; no run id recorded here.

Existing facts that bear on the choice: `ORACLE_ROOT_LENGTH`'s comment
(`node-file-programs.ts`) says the pins hold on Linux and macOS; parity-runner
cases already branch on the host (`path-nul-and-utimes-edge-times.case.ts`
`HOST_STORES_HUGE_TIMES`, `error-shape-errno-syscall.case.ts`).

Dedup: `node-file-pinned-rows-unchecked-node-side` is the oracle side of pins in
general, not the host platform; `esbuild-upstream-twin-tty-oracle-npx-spinner` is
the same class (oracle depends on the host outside CI) for another lane. No trap
or declined concept.

## Question

Is the fs oracle of these lanes Linux-only by contract (the lanes name or refuse
another host), or do host-dependent rows record the host they hold on? Not decided.
