---
area: runtime-js
status: draft
title: node -e unref'd timer fires while the drain confirms the loop is idle
created: 2026-11-18
why: Node exits as soon as only unref'd handles remain; rifty's drain keeps the realm alive a few ms and runs them.
sources: [docs/public/compat/isolate-host.md]
code: [packages/runtime-js/src/internal/event-loop-keepalive.ts, packages/runtime-js/src/builtins/timers.ts, packages/runtime-js/src/builtins/child_process-exec.ts]
---

## Context

Sandbox (ADR-0568): a member of the lifecycle class, compat ⚠️ (row "A run's lifecycle and exit status", measured in `reference/isolate-host-sandbox-lifecycle-class.md`). Owner: runtime-js. Trigger: the next change to the drain's idleness check, or a sandbox consumer finding files from an `unref()`'d timer.

Node v24.16.0: `node -e "setInterval(() => console.log('fired'), 1).unref()"` → no
output, status 0. Isolate host (ADR-0557) prints `fired` 2–3 times (10/10
runs @ 09337abe3); `setTimeout(f, 5).unref()` no longer fires there. Found by
the isolate-host Final+GREEN review; the drain's macrotask idle confirmation is
the owner.
`docs/public/compat/process.md` claims `unref` ✅. Reproduce on the browser
`node -e` path to scope it.

Same-realm child (2026-12-16): `setTimeout(() => process.exit(42), 0).unref()`
exits 42 on 339e55efb and #830, 0 on Node v24.16.0. The child's
`drainGuestMicrotasks()` gives the timer a turn.

### ES module entries (2026-12-09, ADR-0594)

`main.mjs` = `await new Promise((r) => setTimeout(r, MS).unref()); console.log('b');`, isolate
`sandbox.exec`, 10 runs each: MS 1 → exit 0, `b` (10/10); MS 5 and 20 → Node's warning and 13 (10/10).
Node v24.16.0: 13, no `b`, 20/20 at MS 1. So a top-level await on an unref'd timer due within the
drain's idle confirmation is still a false success; longer ones end as Node (isolate `esm-files` row,
200 ms). Same fix as `-e`.

### A signal that came while the program was busy (2026-12-24)

`process.on('SIGTERM', () => { console.log('caught'); process.exit(3); })`, 700 ms of a busy loop,
`console.log('after')`, and the parent's `child.kill()` during the loop: Node v24.16.0 `after`, 0;
rifty (parity `child-worker`, 20e7683ff) `after`, `caught`, 3, 2/2. The same for
`execSync('kill ' + process.pid)` in the Workbench. A program with work left matches Node
(browser-unit `shell-jobs`). In Node the loop is not alive, so nothing reads the signal; here the
signal's message arrives in the turns that confirm the idle loop. A signal the program sends itself
(`process.kill(process.pid)`) already ends as Node's.

## Challenge

challenge: 2026-11-18 — finding capture; no premise critic (README §Challenge)
