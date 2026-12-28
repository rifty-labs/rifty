---
area: perf
subsystem: kernel
status: draft
title: One Node process start costs 285–750 ms before the program's first line (by machine load), and a small real file adds half as much again in transform and file stats
created: 2026-12-23
why: Measured for `node --test`, which starts a process per test file — start is 75 % of a real suite's process time (commander, 108 files), so the runner is 3.6× Node on start cost, not on test bodies
user_story: As a developer running `node --test` or a CLI that spawns Node children, I want a child to start in tens of milliseconds, but today each start repeats kernel load, builtin load, module transform and file stats
sources: [docs/backlog/perf/kernel-worker-prewarm-pool.md, docs/backlog/perf/lazy-builtin-registration-at-boot.md, docs/backlog/perf/loader-carry-resolved-module.md]
---

## Context

Finding, 2026-12-23, main 878989643 (#1070 in), Chromium (Playwright), COI, production build with
`immutable` assets, 8-thread WSL box shared with other sessions (1-min load 120–150 throughout: read
the shares, not the absolute times). A guest program starts children with
`child_process.spawn(process.execPath, [file])`, stdio piped. Stamps in the Worker entry, kernel
entry, node entry, sync RPC client and module loader; not committed. Medians, ms:

| segment | empty `.mjs`, n=15 | one import (commander, 8 modules), n=15 | commander suite, 107 of 108 files |
|---|---|---|---|
| `spawn()` → Worker's first line | 23 | 35 | 16 |
| kernel bundle: load, compile, evaluate | 384 | 402 | 305 |
| kernel ready + init message | 34 | 26 | 33 |
| before the node entry's import | 79 | 79 | 77 |
| node entry bundle (the builtins) | 170 | 183 | 109 |
| before the program | 5 | 9 | 3 |
| **the program's own load** | **39** | **450** | **398** |
| — of it, module transform | 12 (1 module) | 243 (8 modules) | 213 (8) |
| — of it, sync file RPC | 6 (5 calls) | 146 (71) | 132 (80) |

Three children at a time. One at a time, the empty file: 750 in total, kernel bundle 361, node entry
147. Without `immutable` (every chunk revalidated): 768 total, no real difference.

- Of the program's file RPC, 62 calls are `fs.statOrNull` (107 ms) and 18 `fs.readFileHead` (25 ms):
  resolution asks for the same few directories one path at a time.
- Each start fetches 17 files from the HTTP cache, `quickjs.wasm` (503 KB) among them: only a
  program that runs `node:vm` code in the QuickJS engine needs it.
- #1070's transform store does not serve these: it takes modules ≥ 64 KiB, and only in a process whose
  sync requests reach the owner directly, which a child started asynchronously by a guest is not.
- The load decides the absolute numbers: one start in a quiet moment of the same box took 285 ms
  (kernel bundle 107, before the node entry 31, node entry 77, program 41), the same order of shares.
- Whole suite: 54.4 s against 8.8 s for Node 24.16.0 on the same box at the same time (6.2×); an
  earlier pair at the same load gave 57.6 s against 16.1 s (3.6×). Node's own time moves with the
  load by 2×, so the ratio is a range. 25 s of one of the three lanes is the measuring script's own limit
  cutting a file that starts 27 processes one after another (9.0 s alone, 14.9 s beside two copies).

No-COI SDK, 2026-12-28 (PR #1868), an empty `.cjs`, eight starts in turn, `spawn()` → `'close'`, ms, load 7–9 on 32 CPUs, under
`/tmp/rifty-heavy.lock`, one run: 147–171 from the published Worker, Node 24.16.0 11–15 (about twelve times). 465–552 with the Worker
from source (`tests/no-coi`, some 550 modules a child): the tests' cost only. A loaded machine, one run: 216–289, 19–47 and 895–1204.

Not measured: which modules of the kernel bundle take its 300–400 ms (compile or evaluate), no-COI's segments,
an idle box.

## 2026-12-24: one start at a time, production build, Chromium 148

Empty program, medians, ms; the "after" column is another run (16 starts, load average 40–50) than
"before" (40 starts, load about 35), so compare shares; paired runs are in the PR.

| segment, process | static imports | kernel behind `import()` |
|---|---|---|
| `spawn()` → Worker realm | 3 | 3 |
| kernel graph: load and compile | 57 | 38 |
| kernel graph: evaluate | 40 | 12 |
| `process`, rings, handshake | 12 | 12 |
| node entry: load and evaluate | 16 | 19 |
| loader, file read, first line | 5 | 6 |

Chromium caches no compiled code for a module Worker's static imports, only for `import()`; hence
`tools/publishing/workbench-kernel-start.ts`. No gain in a private window (no code cache there).
A typed `node x`, `sh -c 'node x'` and `npm run` each start one Worker and cost the same.

## Where the time could go away

Existing items, now with a number: `kernel-worker-prewarm-pool` (its gate asked for this measurement;
an upper bound of 240–700 ms per start), `lazy-builtin-registration-at-boot` (inside the 110–180 ms of
the node entry), `kernel-worker-graph-first-use` (at most about 50 ms), `loader-carry-resolved-module` (inside the 130–150 ms of file RPC). No owner yet:
small modules in the transform store (210–240 ms), `quickjs.wasm` fetched by every Node process.

## Challenge

challenge: 2026-12-23 — not run (factual capture)
