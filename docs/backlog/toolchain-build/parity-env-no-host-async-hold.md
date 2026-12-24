---
area: toolchain-build
status: draft
title: "Parity worker env installs no host-async hold: a host promise (fetch, `crypto.subtle`, async WebAssembly) is no loop hold there"
created: 2026-12-24
why: the product's kernel workers run `installHostAsyncKeepalive()` (ADR-0529), the parity runner's mirror does not, so a row whose loop rides on a host promise reads a harness exit or keepalive shape as rifty's
sources: [docs/adr/runtime-js/0529-count-host-task-async-node-surface-requests-in-child-realm-keepalive.md, docs/backlog/runtime-js/unref-timer-release-pass.md]
code: [tools/node-parity-runner/src/worker-env-kernel-worker.ts, packages/workbench/src/workers/kernel-worker-entry.ts, packages/runtime-js/src/builtins/host-async-hold.ts]
---

## Context

Found in #1498 (#935): `kernel-worker-entry.ts:75` and `no-coi-program-core.ts:70` call
`installHostAsyncKeepalive()`; `worker-env-kernel-worker.ts` (its parity mirror) does not. There a
pending `crypto.subtle.digest(…)` holds nothing, and its end is no `holdHostIo` release (an
untimed turn), so #935's row
`setTimeout(()=>out('U'),1).unref();crypto.subtle.digest('SHA-256',new Uint8Array(1)).then(()=>busy(10))`
(Node `U`, 30/30) prints nothing in parity while the product runs `U` (unit
`timers-unref-idle.test.ts`, «a host promise's hold ends …»). The row was left out of
`timers/unref-at-idle`.

## Next

Owner toolchain-build (parity runner). Trigger: the next parity row that rides on a host promise.
First step: install the hold in the worker env as the kernel worker does (pre-entry, top level),
the row above added red-first.
