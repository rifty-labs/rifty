# Delays before the worker's act: which isolate-host rows red them

This is the #2253 review's probe (2027-01-01), cited by `../../isolate-host-time-phase-rows-under-load.md`. It ran on the #2253 head `cd666d6412`: 8-core x86-64 Linux, Node 24.16.0, a shared machine whose 5-minute load was kept ≤ 24. The product mutants were never committed.

- `before-act.sh` (runner) and `before-act.py` (summary). They run one file at a time on one thread. `W`/`E` are the reviewer's worktree and evidence paths.
- `before-act-late-req8.diff`: a run's request reaches the worker 8 s later (`pool.ts`). Each of the four files reds it on an assertion (`before-act-summary.txt`).
- `before-act-late-codec8.diff`: the host-value codec loads 8 s longer, once per process (`codec-loader.ts`). On the #2253 head it reds none of `protocol`, `limits`, `child-trust`, `host-functions-acceptance` or `packed-consumer`.
- `late-codec8-main-protocol.txt`: the same mutant against `protocol.test.ts` as on `main` before #2253 (host-call rows at `timeoutMs` 5 s). It reds «an error frame after a call started» and «a call frame after the run ended», by their deadline.
