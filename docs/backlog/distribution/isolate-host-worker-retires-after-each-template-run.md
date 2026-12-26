---
area: distribution
status: draft
title: At 8 template runs at once a worker retires after two of three rounds of four
created: 2026-11-29
why: After four sandbox `exec`s at once over the four-library template a worker retires in 21 of 32 rounds of four (24 of 32 in the review), 1–28 MiB over the 256 MiB line, so one or both workers of each round of 8 are new (spawn, the template again, a cold compile): ~865–985 ms there against ~515–570 on a kept one.
sources: [docs/backlog/distribution/reference/isolate-host-worker-retire-cost/README.md, docs/backlog/distribution/reference/isolate-host-exec-phase-breakdown/README.md, docs/backlog/distribution/reference/isolate-host-template-layer/README.md, docs/backlog/distribution/reference/isolate-host-exec-phases/README.md, ADR-0563, ADR-0572]
code: [packages/isolate-host/src/child/main.ts, packages/isolate-host/src/protocol.ts, packages/isolate-host/src/pool.ts]
---

## Context

Alone it is closed by the template layer (ADR-0572, PR #517): a worker's RSS is judged after its last isolate is disposed and without
the templates it holds; 120 empty runs in a row took one worker, 120 pdf runs two, the second from run 103 (before: one worker a run). Left, linux-x64, WSL2, the
four libraries, Node 24.16.0 (2026-12-01):

- 8 pdf at once: the review of PR #517 counted 24 retirements and 0 pool idle-ends in 2 processes × 8 rounds, each at own RSS
  257–281 MiB (84 of template held beside it); a patch keeping two idle workers changed nothing (873 / 907 against 892 / 945 ms). Here
  (`reference/isolate-host-template-layer/retire-count.mjs`, 2 processes × 8 rounds, 2 × 8 × 2 = 32 rounds of four): 10 of 10 and 11 of 12 workers ended by a retire frame, 1 without one; own RSS
  258–284 MiB (read by the consumer as the frame arrived, 84 subtracted: not the value the worker judged).
- In a round the latencies fall in two groups (`runs/pair-2.jsonl`, grouped by latency: no worker per call in the record): three of the five
  kept rounds spawned one worker: 513–569 ms on the kept one, 865–908 on the new; two spawned both: all eight 930–984.
- xlsx alone: 2 workers over 80 runs in each series here (the second from run 9, 71 and 54 on PR #517's `dab5881b3`, 17 on `d99679ad6`); 4 workers over 130 runs, RSS up to 328 MiB, in the review. Whether
  it has a plateau below the line is open.

- 2026-12-03 (PR #524): part of the retirements above may not be what stays. isolated-vm frees a disposed isolate on the pool
  thread that last held it, after `dispose()` returns, with no JS signal; a judgement read in between counts the run's heap and
  template copy. Inferred from one diagnostic CI run (linux-x64, run 47153596907; the worker logged its RSS at the judgement and
  re-read it; one sandbox, 40 docx + exceljs runs): retired at own 277, 268, 288 MiB on its 3rd, 2nd and 23rd run, 96–119 over the
  run before; reads 66–75 MiB lower 2.9–5.8 ms after a judgement; one worker held 190–192 from run ~10 to ~25 (one worker, one run).
  Now a read over the line right after the worker's last isolate ended (its run, or its heap limit) is re-read for up to 100 ms:
  a guess, not a measured bound (no free later than 5.8 ms seen, linux-x64 CI, one run; a later one retires as before, now after
  the run's `gone`: ADR-0563 Corrections 2026-12-03). Not re-measured with it: xlsx alone over 80–130 runs (the
  review's «RSS up to 328» is own 244, under the line: those retirements may be this one), 8 at once (four isolates of a worker
  live: own RSS there is not a plateau of one).
- Open options for the free, not started: a completion signal from isolated-vm (`IsolateDisposeWait::Join` exists natively, not
  exposed: a patch to or an upstream change in isolated-vm); detaching the template copy's backing store in the guest before
  dispose (unverified: V8 would free it at once, taking ~84 MiB out of the window; the heap left stays timed; touches the guest
  contract, `isolate-guest/src/guest/entry.ts`).

- 2026-12-09 (PR #744, Node's young generation per isolate: 16 MiB semi-spaces; main `0295d0daa` interleaved in one lock hold,
  load 9–17): 80 xlsx on one worker: main 2 workers in 4 of 4 series (the second from run 50–56), the head 3 in 4 of 4 (from 28–36
  and 56–65); 120 empty / pdf: one worker on both (RSS after a run up to 240–247 / 320–327 main, 257–260 / 327–337 head);
  `retire-count.mjs` 8 pdf at once: retire frames 10, 9 (main) / 8, 11 (head) of 16, own RSS at the frame 259–327 / 339–360;
  20 rounds of 4 allocating `runCode`s: 1 new worker on main, 2–4 on the head. One more renewal per ~25–40 heavy runs, kept by
  the manager (ADR-0557 Corrections 2026-12-09; 8 MiB semi-spaces declined: retirements as main, 12 of 51 reports lost again).

- 2026-12-24 (PR #1439's paired series, one sandbox at a time: `reference/isolate-host-exec-phase-breakdown/pair.mjs`, light level,
  6 cycles × 2 builds × 5 rounds × 10 rows, warm; linux-x64 WSL2, Node v24.16.0, load1 1.3–1.8 in 10 of 12 blocks, 10.7 / 8.4 in the
  last two; main `8a317e5c0` and the PR head; raw runs not committed): 36 retirements in 600 `exec`s, 3 in each of the 12 runs, each
  after an xlsx (20), docx (13) or pdf (3) generator run. Each time the next call's request sat 99.1–101.0 ms (median 100.4) in the
  pipe (`wire.in`; the other 528 warm calls: median 0.07, p99 6.5, max 13.7) — `settle()`'s whole `RELEASE_WAIT_MS` — and the
  `retire` frame came during that call; the call after it spawned a worker (cold `empty` 571–634 ms against ~115 warm, ~146 of it the
  probe's own cost at worker start). 33 other warm calls waited 2.6–13.6 ms (mostly 3.6–6, after pdf, `require exceljs`, docx):
  consistent with a free inside the bound (2.9–5.8 ms seen on CI), not logged as one. The probe README's earlier series: 1 retire per
  38 template `exec`s (light + full); here 1 per 17, three generator rows in every round. Uninstrumented (plain level, the PR's final
  head, 30 rounds × 10 rows, load 1.5–6.0): 15 of 300 calls 91–102 ms over their row's median, and each of the 15 calls ≥ 300 ms over
  its median (a cold worker: ~+314–333 ms) right after one of them; no phases at that level.

Not measured: where what stays lives (allocator retention or live memory), and whether it returns; other artifacts; macOS.

## Question

Owner: distribution (isolate host). What to do about one or two new workers per round of 8 (what stays in a worker is not known: Not
measured). Trigger: a consumer whose template runs come in bursts of four or more (at exactly four not measured), or generator runs one after another, one at a time (2026-12-24: 1 call in 17 waits ~100 ms, the next pays a cold worker). Not to be tuned without the
memory side measured (manager, 2026-12-01).

2026-12-01 (PR #516; linux-x64, Node v24.16.0): the row `sandbox-template-layer.test.ts` «a worker that ran over a template is not retired for holding it» is red now
and then: CI of PR #516's `7ae85c29b` (4 workers, expected at most 1), of main's `b179fc52a` (2), locally 1 of 3 runs of its file on main `004c01d4a` on four CPUs and
once in a full isolate suite on PR #516. Alone it is green 8 of 8 on both. The worker's `VmRSS` after each of 12 runs of that row's program over the template
(`require('docx'); require('exceljs')`), read 30 ms after the result, MB, first → last, in two rounds on all CPUs and on four: main 258–259 → 316–323; PR #516 (its guest 174 KB
larger) 257–260 → 317–322 on all CPUs, and on four 260 and 266, then a new worker from 248–249 (it took one more at that point in both rounds, where main took none in two); about +6 MB a run on
each, the template's bytes included. Cause: the isolate track's investigation, not this measurement.

2026-12-24 (answers «Not measured: where what stays lives» for `runCode`; linux-x64, 8 CPUs, glibc 2.43, Node v24.16.0; load 32–88, so a time is
good only against its pair). Bursts of 4 `runCode('console.log(1)')` on one worker, the line moved away in a copy of the build:

- RSS after 4 / 20 / 40 / 200 / 400 / 1 200 calls: 179 / 212 / 224 / 231 / 241 / 254 MiB. A plateau, at the line: after 200 calls nine
  workers held 230–241 (5) or 264–267 (4); the two groups differ by one ~34 MiB block of glibc's main arena, returned or not (whose: not found).
- What stays at 231 MiB: malloc memory free but not returned ~70 (~105 in the high group; arenas 10 → 39 as threads go 15 → 32; `malloc_trim(0)`
  gives 40–90 back); V8 pages of disposed isolates' young generations ~65 (about 50 less at `memoryLimitMb: 64`; gone after 12 s idle);
  binary and libraries 48; the worker's own V8 heap 25 (14–16 used after a GC at any count, 1 200 and 2 400 calls included); malloc in use 12
  (+ ~2 KiB a call, as isolated-vm alone: 1–1.9); external 3. No growing structure of ours found.
- At the 256 line: 14 new workers over 5 200 calls in 11 consumers, a worker's life 56–96 calls or, once, 2 148. A new worker's call 319 ms
  against 57 warm, its burst of 4 376 against 90. `malloc_trim` has no JS API in Node.

Tried and not taken: `MALLOC_ARENA_MAX=N` in the worker's environment. The bar (manager): no class of calls slower than without it beyond the
noise. Pools with and without it in one consumer, steps interleaved, the line moved away; warm wall, median of the paired ratios [95 %]; «same» = a
second pool without it:

| 4 at once | same | 2 | 4 | 8 |
|---|---|---|---|---|
| buffers of 200–1 000 B, run 1 (43 steps) | +0.9 % | +125 % | +37 % | +2.3 % |
| the same, run 2 (93 steps) | +0.8 % [−1.7 +5.2] | — | +85 % [+49 +99] | +6.3 % [+0.7 +10.6] |
| … run 2: total wall / CPU / voluntary switches a step | +1.5 % / +0.5 % / 21 594 (without: 22 137) | — | +71 % / +39 % / 63 319 | **+26 % / +16 % / 36 751** |
| buffers of 1–65 KiB, runs 1; 2 | −1.3; +1.1 % | +31 % | +6.8; +5.3 % | +2.0; −3.1 % |
| `console.log(1)`, runs 1; 2 | +4.3; +1.2 % | +22 % | +8.4; −5.0 % | −1.4; −9.8 % |
| 4 MB of output; objects; zlib | −2.5; −5.0; +3.1 % | — | +11; +4.0; +3.1 % | +5.5; −0.4; +3.8 % |
| template pdf; docx; xlsx | −2.6; −2.4; +8.4 % | — | +3.8; +3.2; +18 % | +1.1; +4.6; +1.6 % |

The isolates of a worker wait for each other's arena: the switches and the CPU rise with the wall. At 8 it depends on which threads share an
arena: 27 % of run 2's steps took over 1.5 × the pair's time, none of «same». The gain was real: with 2, 1 new worker over 5 200 calls instead of
14, and RSS after the small-buffer class 643 / 751 / 945 MiB at 2 / 4 / 8 against 2 375. Not measured: replacements at the line with 8 over a long
run, other values, musl, macOS. So the variable is not set: a replaced worker is an honest cost, isolates waiting for each other a slower warm call.

2026-12-25 (the decision sheet: `reference/isolate-host-worker-retire-cost/`, its README has the tables, method and raw runs; main `bf53b9044`,
`packages/isolate-host/src` unchanged since. linux-x64 WSL2, 20 threads, glibc 2.39, Node v24.16.0; three lock holds, load1 0.8–11.4, mostly 1.2–2.5;
every option a patch or spawn setting on a copy of the build, logging identical in all builds, `plain` without it counted the same: plain 69, main
68 per 1000):

- **The line against the work.** Main, one at a time, the agent-turn rotation (empty, pdf, xlsx, docx, pptx, `runCode`):
  - per 1000 calls: 67–70 retirements, 72–81 waits of ~100 ms, 67–70 colds (n 600 + 7 × 360);
  - a worker lives 12–16 calls;
  - a cold call pays +348 ms (n 169), a wait +99 (n 192). Computed: ≈ 31 ms a call on average.

  Rows alone, per 1000: xlsx 53, docx 67, pdf 20, pptx 13, `runCode` 100, empty 0. At 4 and 8 at once, back to back, a worker is
  almost never idle: 0–1 retirements in 1000 calls, own RSS 664–695 MiB a worker, pool peak 2 250 MiB at 8.
- **Plateau, line moved away** (own RSS at judgement): empty 187, pptx ~264, xlsx ~320, pdf ~364 (275 block median after the free), `runCode` 445, docx 339–429.
  The rotation is still rising at call 600 (519 median at 400–600). Every heavy row sits above 256.
- **What stays: glibc's free memory.**
  - At the median judgement on main: arenas 108 MiB, 96 of it free, 11 in use.
  - At call 600 without the line: arenas 450 MiB, 437 free, 13 in use; 44 arenas. None of it returns in 30 s idle.
  - V8 pages of disposed isolates, ~57 MiB, return by themselves after ~9–10 s idle. A shorter memory-reducer delay changed nothing.
  - The worker's own heap (17–20) and malloc in use (11–13) do not grow.
  - Each run's 84 MiB template copy is freed by isolated-vm 2–10 ms after `dispose()`: that is every short wait.

  Mechanism, from `mallopt(3)`: glibc's dynamic mmap threshold rises to 32 MiB after the first free of a large chunk, so buffers of
  128 KiB–32 MiB land in the arenas and stay there.
- **Options**, the rotation, one at a time, n 360 each, against neighbouring main blocks:
  - (d) `GLIBC_TUNABLES=glibc.malloc.mmap_threshold=131072` in the worker's env at spawn: 0 retirements, 0 waits, 0 colds. Plateau
    238 (p90 245) over 1 500 calls. 4 at once: 484 a worker against 685; 8 at once: pool peak 1 746 against 2 250. Own price, 4
    paired cycles: warm +1.6…+6.1 ms a row, worker CPU +4 ms a call. At 32 KiB: plateau 200, warm +6…+11, CPU +22. `trim_threshold=0`
    also pins the threshold: plateau 225, CPU +10. Touches README §Security «Workers start with an empty environment»; glibc only.
  - (b) `RELEASE_WAIT_MS` 20: retirements unchanged (67 against 67). Every free inside 100 ms came inside 20. The waiting call
    −80 ms. Touches README's 100 ms.
  - (c) replacement spawned at the `retire` frame, and also sent the template: a cold costs +232 / +163 ms instead of +348. Price:
    pool peak +61 / +136 MiB, ~0.24 s of overlap a retirement.
  - (a) line 288 / 320 / 384: retirements 50 / 31 / 14 per 1000; worker peak +29 / +52 / +116 MiB. Every bound with B rises by
    L − 256, and the line does nothing at 8 at once.
  - What a dispose-complete signal from isolated-vm would save (named, not built): +5 ms on 18–22 % of rotation calls (85 % of pdf).
- Ranked: d (128 KiB, or 32 KiB for margin), then b; they combine. c only where d does nothing (musl, macOS) or above d's plateau.
  a is dominated.
- Not measured:
  - other glibc versions, musl, macOS;
  - series past 1 500 calls, and other workloads. d's margin under the line is 11–18 MiB at p90;
  - d under memory pressure or sustained load, and over a long run at 8 at once.

2026-12-26 (is d the bridge's? `reference/isolate-host-worker-retire-cost/` §Is it the layer's?; one hold of 5 min, load 12.5–25.6,
plus a second hold of 44 s for the 1- and 4-thread rows, load 13.6 → 9.5):
- The retention is glibc's. Plain Node without isolated-vm, churning `Buffer`s of 128 KiB–32 MiB, keeps free arena memory: 1–120 MiB
  on the main thread, 84–171 on 1 worker thread, 336–656 on 4, 3 768–4 819 on 16. `mmap_threshold=131072` takes every case to
  1–6 MiB, at 1.7–3.0× wall run by run in that pure-churn pattern (one run 6.7× at load ~25) (+1–3 % on the real rotation, 2026-12-25).
- In the worker, of the allocations that feed the arenas (128 KiB–32 MiB):
  - isolated-vm's per-isolate copy of the 8.6 MiB guest source: 52 % on the rotation, 30 % on `runCode`;
  - V8 and Node internals (JSON, string table, code-cache deserializer, parser): 43 / 70 %;
  - the guest's ArrayBuffers: 5 / 0 %;
  - spread over ~18 threads a worker on the rotation.

  In the worker the tunable removes the growth, not the rest: ~100 MiB stays free in 45 arenas.
- Verdict (withdrawn in the next entry: it assumed glibc stays under isotape): with a no-copy, one-thread bridge d still pays, less. That is roughly 85–170 MiB a worker by the 1-thread control, against
  today's 96 MiB at a median judgement and 437 MiB at the plateau. An estimate: isotape itself not measured.

2026-12-26, decision (user, verbatim):
- «Мне просто казалось, что в наш пакет выше границы слоя изолейтора, тот, который сейчас изолейт ВН, а позже будет изотейпа,
  знания про такие штуки протекать не должно.»
- «ок» — to the manager's recommendation «не делать ни d, ни b, выводы в backlog с пометкой: переезжает в isotape».

Manager's reading: «изолейт ВН» = isolated-vm, «изотейпа» = isotape. How bytes cross the boundary (copies, memory a process keeps) is the
isolation layer's to decide, not `@riftydev/isolate-host`'s.

- **d (`GLIBC_TUNABLES` at spawn) and b (`RELEASE_WAIT_MS` 20) are rejected.** Both are knowledge of the layer below placed in our
  package. Nothing changes in `packages/*`; the probe stays as the record.
- **Mechanism:** glibc's dynamic mmap threshold under isolated-vm. Under isotape on PartitionAlloc it does not arise. This comes from
  reading isotape's code (`a8f09b3`); nothing was measured:
  - its default `ptrcomp` feature brings PartitionAlloc in place of `malloc` / `operator new` for the whole process
    (`malloc/partition_alloc.rs`);
  - a buffer over 960 KiB gets its own reservation, returned with it (`addresses.rs`);
  - V8's pages are given back by a thread (`kept_pages.rs`).
  What PartitionAlloc keeps of frees below 960 KiB is not measured.
- **Moves to isotape** (manager's list), out of isolate-host: `youngRoom`, the retirement by RSS, `settle()` and its `RELEASE_WAIT_MS`, and the guest
  bundle's code cache.
- This item stays open for that move. Until then a worker retires as measured on 2026-12-25: ~68 per 1000 calls one at a time, and
  almost none at 4 or 8 at once back to back, where RSS reaches ~690 MiB a worker; rounds with idle between, as in the title,
  retire as before.

## Challenge

challenge: 2026-12-01 — none yet (rewritten as the remainder of PR #517, numbers from its review and its reference)
