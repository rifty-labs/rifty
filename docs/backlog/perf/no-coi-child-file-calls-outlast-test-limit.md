---
area: perf
status: draft
title: "Without isolation css-loader's tests under jest's workers run ten times longer than in Node and pass their own time limits"
created: 2026-12-28
why: the same 625 tests take 7–8 s in Node, 14–18 s with isolation and 80–83 s without; there four tests run out of their 5 or 10 s
user_story: As a developer on a page without cross-origin isolation, I want `jest` with workers to end as in Node, but today tests that load a large tool fail by time
sources: [webpack-contrib/css-loader be04ec2 (7.1.5), docs/adr/runtime-js/0539-serve-no-coi-child-filesystem-calls-through-service-worker.md]
code: [packages/runtime-js/src/ipc/no-coi-child-transport.ts, packages/service-worker/src/sync-fs-bridge.ts]
---

## Context

`main` 807111db0c0, Node 24.16.0, Chromium of Playwright, css-loader 7.1.5 (`be04ec2`), `npm ci`, then
`NODE_ENV=test npx jest -w 4` twice in the same project, 2026-12-28, on a busy machine:

| host | run 1 | run 2 | tests |
|---|---|---|---|
| Node | 8.3 s | 7.4 s | 624 passed, 1 skipped |
| COI | 18.1 s | 13.8 s | 624 passed, 1 skipped |
| no-COI | 83.2 s | 80.0 s | 5 failed, 619 passed, 1 skipped |

The five are the same in both runs. Four say `Exceeded timeout of 5000 ms` (`import-option`, the first two tests) or
`of 10000 ms` (`loader`, `sourceMap-option`, the first test of each). The fifth, the next test of
`sourceMap-option`, gets the other configuration's module: the test before it is still running.

A jest worker is a child process; without isolation each of its file calls is a synchronous request through the Service
Worker (ADR-0539). One call from a lone child, the owner idle, same day, on a later commit with a timing probe in the
path: `statSync` 0.9–1.5 ms on average, 0.03 ms with isolation; 1 KB read 0.9–1.3 ms against 0.02–0.04 ms; with a busy
owner 2–3 ms. How many calls css-loader's workers make was not counted: that the calls are the whole 65 s is a guess.

Neighbours: `child-module-candidates-in-one-request` (fewer requests for a module, declined at 0.9 s of a start),
`no-coi-child-watch-reads-tree-per-file` (a watched tree).

Declined before: a child-side cache of the project's files or a way past the owner (`docs/adr/README.md` §Declined
concepts: a file could be stale), an OPFS mailbox (ADR-0539: needs storage, has to poll) and a snapshot (ADR-0539: not
the live files). They were judged without a program that fails by time.

## Question

Is a program that fails by time reason enough to reopen one of these, and which? The user decides: some of them hand a
child the project's files through the browser's storage.
