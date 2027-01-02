---
area: runtime-js
status: draft
title: "`fs.statfs` on OPFS: two answers one job settles reach the second callback after an `exit()` in the first"
created: 2027-01-01
why: "An `exit()` or fatal error in the first of two `statfs` callbacks ends Node's process there; in rifty a second estimate answered in the same job still runs its callback and its writes land. Not seen in Chromium, which answers each estimate in a task of its own."
sources: [docs/backlog/runtime-js/node-eval-work-queued-at-exit-runs.md, docs/public/compat/fs.md]
code: [packages/runtime-js/src/builtins/fs-statfs.ts, packages/runtime-js/src/builtins/fs-io-turn.ts, packages/vfs/src/store-space.ts]
---

## Context

B05 (`t3/fix-b05-fsync-callback-after-exit`, 2027-01-01): a request a store answers later settled in the store's
own job (`stillInFlight`), so two answered in one job were delivered in one microtask checkpoint and an `exit()`
in the first callback could not drop the second. The fsync family now settles in a completion turn of its own
(`stillInFlight(later, true)`); `statfs` and `promises.statfs` on OPFS (the site's `navigator.storage.estimate()`)
kept the job.

- Seen: in process, `estimate()` supplied so that one job answers both (`fs-late-answer-exit.fault.test.ts`,
  declared rows): `cb null; exit 3; cb null`, `marker2` written. Live Node 24.16.0: `cb null; exit 3`, no marker.
- Not seen: Chromium, the SDK runtime Worker on OPFS — each estimate answers in a task of its own, the second is
  dropped at the end as Node's (browser-unit `fs-late-answer-exit.spec.ts`, equal on main and with B05).
- Why no completion turn: the estimate races the completion of a `write` asked after the `statfs`, and a turn
  queued at its answer loses more often. Node 24.16.0, 30 runs: `statfs` before `write` 30/30 (`statfs | write |
  pstatfs` 16, `statfs | pstatfs | write` 14). Chromium, program `statfs; fsync; promises.statfs; write`, 2027-01-02:
  `statfs` first 50/50 without the turn (as main), 43/50 with it; on a busy machine (load 30) 5/8 and 3/8: `write`
  before `statfs`, not Node's order, is there without the turn too.

## Question

Is there a browser whose `estimate()` answers two calls in one job (then the second callback runs after an
`exit()` there), and can `statfs` be dropped at the end without a turn that reorders it against a `write`?

## Challenge

challenge: 2027-01-01 — finding capture; no premise critic (README §Challenge)
