---
area: distribution
status: draft
title: "Data loss: a no-COI child process drops what a promise job queued in an `'exit'` listener prints and writes"
created: 2026-11-29
why: "Node runs a promise job an `'exit'` listener queues at a natural exit, so its output and its file writes land; a no-COI `spawn`/`fork` child requests its end as the listeners return, so the job may not run"
sources: ["PR #491 outside review round 2 (manager-relayed, 2026-11-29)", docs/backlog/runtime-js/next-tick-order-as-node.md, docs/backlog/runtime-js/reference/next-tick-order/README.md]
code: [packages/runtime-js/src/ipc/no-coi-child-worker.ts]
---

## Context

Reproducer `docs/backlog/runtime-js/reference/next-tick-order/programs/exit-listener-microtask-write.cjs`:
writes `witness.txt` = `before`, then an `'exit'` listener logs `exit` and queues
`Promise.resolve().then(() => { log('mt'); fs.appendFileSync('witness.txt', ',mt') })`.
Node v24.16.0: `exit,mt`, `before,mt`, 0 (300/300).

Done 2026-12-24: the no-COI project command and runBin end after the jobs their `'exit'` listeners
queued (`exitNodeProcessAfterJobs`, the COI repair of #1444): `tests/no-coi/no-coi-process-exit-status.spec.ts`
rows `job-*` and `exiting-deleted-tick` on both hosts vs live Node, `no-coi-project-command-exit.test.ts`
(the job's file lands). COI Workbench, isolate `runCode`/`exec`: Node's too.

Left: a no-COI child process (`spawn`/`fork` inside a command, `no-coi-child-worker.ts`) still calls
`exitNodeProcessNaturally` and posts `control:self-exit` as the listeners return; whether its parent cuts
the job's output is not measured. Its process has a control port, so the repair is not the same line.

A no-listener throw in such a job crashes the toolchain Worker, as every no-listener async throw there
(draft `distribution/no-coi-command-unhandled-rejection-exit`; row `declared: … job-throws`).

Compat: `docs/public/compat/process.md` row «Work an `'exit'` listener queues …» ⚠️.

## Question

Does a no-COI child's natural exit lose what its `'exit'` listeners queue, and does `exitNodeProcessAfterJobs`
fit a process whose end is a `control:self-exit` frame? Owner: distribution (no-COI command lifecycle).

## Challenge

challenge: 2026-11-29 — finding capture; no premise critic (README §Challenge)
