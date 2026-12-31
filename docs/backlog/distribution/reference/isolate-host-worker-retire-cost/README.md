# What a worker's retirement at 256 MiB costs, what the memory is, and the options' price

Decision sheet for `distribution/isolate-host-worker-retires-after-each-template-run` (2026-12-25 entry). Measurement only:
every option is a throwaway text patch or spawn setting on a copy of the built package (`variants.mjs`). No product change.

**Rerun:** `OUT=<dir> run.sh [h1|h2|h3|h4|all]`, from a checkout with Node v24.16.0 first on `PATH`, pnpm 11 and gcc. It does install,
build, the four-library template (`../isolate-host-exec-phase-breakdown/make-template.ts`), the measurement addon (`minfo.c`) and the
variant builds, then each hold's blocks under `/tmp/rifty-heavy.lock` (`plan.mjs`: one consumer process per block, load1 ≤ 20
before each), then the tables (`analyze.mjs`, `pairs.mjs`, `penalty.mjs`, `warm.mjs`). Time: h1 ~22 min, h2 ~41, h3 ~32, h4 ~6 (`layer.sh`, §Is it the layer's?).
A hold's dir that is not empty (`OUT/h1` of an earlier run) is refused: remove it and its `OUT/h1.md`, or give another `OUT`.
The template in `OUT` is reused, addon and builds are made anew. A failed block (driver error or a call not ok) stops the hold with
exit 1; the table scripts refuse a plan with a failed or missing block, `bigalloc.mjs` a block with a call not ok.
Raw runs: `runs/h{1,2,3,4}.tar.gz` hold every block's `calls.json` (consumer), `plog/<pid>.jsonl` (worker), `rss.json` and
`smaps.json`. Tables as printed: `runs/h{1,2,3}.md`, `runs/h4-*.md`.

**Where measured:** WSL2 (Linux x64, i5-13600KF, 20 threads, 27 GiB), shared; glibc 2.39 (Ubuntu); Node 24.16.0, V8
13.6.233.17, isolated-vm 7.0.2. Built from `main` `bf53b9044`. 2026-12-25, three holds of the lock. load1 at block starts and ends:
h1 0.8–8.1, h2 1.1–9.9, h3 1.3–11.4 (most blocks 1.2–2.5). One machine, one glibc; macOS and musl were not run.

## Method

- **Consumer** (`driver.mjs`) uses the public API only: `registerTemplate`, `createSandbox`, `exec`, `runCode`. `--conc K`
  sandboxes each run their own loop. A rotation, as an agent turn makes it, is `empty`, `pdf`, `xlsx`, `docx`, `pptx`,
  `runCode`; box *b* starts at row *b*. The generators are `packages/isolate-host/tests/fixtures/template/*.cjs`. `runCode` builds
  200 000 objects and prints their JSON's length. The driver hooks `ChildProcess.spawn` to log each worker's spawn and exit, each
  request line it writes (call id, time), the `retire` frame on fd 3, and VmRSS plus utime + stime of every live worker every
  20 ms (per-worker peak, pool peak, overlap, CPU).
- **Worker** (`LOG` in `variants.mjs`, identical in every build including `main`) writes one JSON line per event:
  - each request read;
  - each judgement after a run's isolate ended with the worker idle. It logs `ownRss()` (templates out, the value the worker
    decides on), the pending bytes, and glibc's `mallinfo2` (through `minfo.node`, measurement only) next to V8's
    `getHeapStatistics`. It then reads `ownRss()` every 1 ms for 150 ms, or until the next request arrives;
  - every `settle()` end, every retire, and once a second while idle more than 500 ms.

  Main's decision code runs as shipped.
- **Instrumentation check:** `plain` (no log patch, counted from retire frames) against `main`: plain 69, main 68 retire frames and late
  spawns per 1000 (n 360 each). The logging does not move the counts.
- **Counts per 1000 calls:** *retire* = retire events; *wait* = a request read ≥ 50 ms after it was written, on a worker's
  2nd or later call, after start-up; *cold* = a call that was its worker's first, the start-up workers excluded; *short wait* =
  2–50 ms. Latency: per-row medians of warm calls, against `main` blocks in the same hold (ABBA order), or as paired cycles
  (`warm.mjs`). Mean call across whole blocks varies ±30 ms between `main` blocks of one hold (242–307 ms, h2), so it is noisy.
  Where it says «computed», the gain is avoided colds × cold penalty plus avoided waits × wait penalty, both measured.

## 1. Where the line sits against real work (main, line 256)

| series (c = calls at once) | n | retire / wait ~100 ms / cold per 1000 | a worker's life (calls) | own RSS at judgement, MiB med / p90 / max | after the free (least read in 150 ms) med / p90 / max |
|---|---:|---|---|---|---|
| rotation, c1 (h1) | 600 | **70 / 78 / 70** | 12–16 | 237 / 316 / 359 | 223 / 259 / 359 |
| rotation, c1 (h2, 7 blocks) | 7 × 360 | 67–69 / 72–81 / 67–69 | ~14 | 236–238 / 312–328 / 353–362 | 221–223 / 258–259 |
| rotation, c4 | 1000 | 0 / 0 / 0 | 1000 | (idle once) 685–687 | — |
| rotation, c8 (2 workers) | 1000 | 0–1 / 0 / 0 | ~500 | 664–695 | — |
| xlsx, c1 | 150 | 53 / 53 / 53 | 15–22 | 226 / 257 / 267 | 226 / 257 / 267 |
| pdf, c1 | 150 | 20 / 20 / 20 | 24–49 | 322 / 343 / 345 | 237 / 256 / 345 |
| docx, c1 | 150 | 67 / 67 / 67 | 13–16 | 249 / 336 / 359 | 218 / 261 / 359 |
| pptx, c1 | 150 | 13 / 13 / 13 | 23–86 | 247 / 313 / 348 | 243 / 253 / 348 |
| empty, c1 | 200 | 0 / 0 / 0 | 200 | 186 / 188 / 189 | — |
| runCode, c1 | 200 | 100 / 100 / 95 | 10 | 220 / 275 / 281 | — |

The «own at judgement» read is taken right after `dispose()` and still holds the run's template copy: 84 MiB, freed 2–10 ms later
on isolated-vm's thread. «After the free» is what the worker keeps.

**Plateau** (line moved away: `away`; own at judgement by call index on the one worker, MiB median):

| series | calls 1–4 | 10–19 | 20–49 | 50–99 | 100–199 | 200–399 | 400+ | plateau (own at judgement) |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| rotation c1 (600) | 180 | 282 | 342 | 417 | 450 | 499 | 519 (p90 607, max 611) | none by 600, growth slowing |
| rotation c4 / c8 | | | | | | | 691 / 679 at the end | — |
| xlsx (150) | 185 | 246 | 291 | 308 | 318 | | | ~318–320 from ~100 |
| pdf | 275 | 326 | 355 | 362 | 363 | | | 363–364 from ~50 (275 block median after the free) |
| docx | 255 | 369 | 412 | 339 | 339 | | | 339–429, oscillating |
| pptx | 176 | 230 | 247 | 259 | 264 | | | ~264 from ~100 |
| empty | 152 | 174 | 185 | 187 | 187 | 187 | | 187 from ~20 |
| runCode | 180 | 348 | 436 | 443 | 445 | | | 445 from ~20 |

Every heavy row's plateau is above 256, so retirements do not fade with time. At 4 or 8 at once, back to back, a worker is almost never idle,
so the line is almost never judged: own RSS reaches 664–695 MiB per worker and the pool peaks at 2 250–2 260 MiB for 8 at once
(VmRSS, templates included).

**What a call pays** (rotation c1, the call's median minus the same row's warm median in the same block, `penalty.mjs`):
- cold: +348 ms [264…469] (n 169, h2) / +394 (n 84, h1);
- wait: +99 ms [76…172] (n 192);
- short wait (a free inside the bound): +5 ms (n 485). Short waits hit 175–217 calls per 1000 on the rotation and 853 per 1000 on pdf.

Computed gain if nothing retired: 67 × 348 + 75 × 99 per 1000 ≈ **31 ms per call** on average. The measured mean-call delta
between `away` and `main` in h1 was −40 ms (not paired).

## 2. What the retained memory is

Worker composition. smaps kinds per `smaps.mjs`; glibc numbers from `mallinfo2`. MiB:

| | own | glibc arenas (all) | of which free | in use | malloc mmap (= template held) | V8 own heap | smaps heap + arena64 / anon / file | arenas |
|---|---:|---:|---:|---:|---:|---:|---|---:|
| main, rotation c1, at judgement (median) | 237 | 108 | 96 | 11 | 84 | 18 | — | 21 |
| away, rotation c1, call 600, idle 0.2 s | 520 | 450 | 437 | 13 | 84 | 20 | 379 / 174 / 52 | 44 |
| … idle 10 s | 463 | 450 | 438 | 13 | 84 | | 379 / 117 / 52 | |
| … idle 30 s | 457 | 450 | 440 | 13 | 84 | | 379 / 111 / 52 | |
| away + mmap_threshold 128 KiB, call 600 | 246 | 116 | 104 | 13 | 84 | 20 | 112 / 167 / 52 | 45 |
| … idle 10 s | 194 | 115 | 104 | | | | 112 / 115 / 52 | |

What this shows:
- **glibc keeps freed memory.** Free bytes in the arenas grow with calls and come back neither at the judgement nor in 30 s idle:
  96 MiB at the median judgement on main, 437 MiB at call 600 without the line. In use stays 11–13 MiB.
- **V8 pages of disposed isolates** are ~52–57 MiB of `anon`. They return by themselves after ~9–10 s idle (anon 174 → 117,
  own −57). `--gc-memory-reducer-start-delay-ms=100` in the worker (`awaymr`, `mr`) changed neither the time nor the counts
  (67 / 69 per 1000). This happens in V8 / isolated-vm, not rifty.
- **Live structures of ours:** none grows. glibc in use stays 11–13 MiB and the worker's own V8 heap 17–20 MiB, from call 4 to
  call 600 (as PR #1504 found for `runCode`).
- **The template copy of each run** (84 MiB, mmapped): isolated-vm frees it 2–10 ms after `dispose()` returns. That is every short
  wait.

**Why glibc keeps it.** After the first free of an mmapped chunk, glibc raises its mmap threshold up to 32 MiB (and the trim
threshold to twice that). From then on, buffers of 128 KiB–32 MiB are carved from the 20–45 thread arenas and stay there as free
memory. `mallopt(3)`: setting any of `M_MMAP_THRESHOLD`, `M_TRIM_THRESHOLD`, `M_TOP_PAD`, `M_MMAP_MAX` turns that adjustment off.
The tunables below do it from the environment. This mechanism is inferred from those documents; the effect is measured.

Reference only: `malloc_trim(0)` before the judgement (`trimref`, through the addon; Node has no API for it) gave 23 retirements
per 1000 against 70 (n 300 / 600).

## 3. Options

All rotation c1 unless named. Main's numbers come from the neighbouring blocks of the same hold.

| | option | retire / wait / cold per 1000 (main) | gain per call: average (on the affected call) | price | documented promise touched | smallest mechanism |
|---|---|---|---|---|---|---|
| **d** | `GLIBC_TUNABLES=glibc.malloc.mmap_threshold=131072` in the worker's env at spawn | **0 / 0 / 0** (68 / 75 / 67), n 360; xlsx, docx, runCode alone 0 | ≈ 31 ms computed (−348 per cold, −99 per wait, both gone); mean −49 vs its main pair | warm +1.6…+6.1 ms a row, CPU +4 ms a call (~+1–3 %; 4 paired cycles, h3); RSS **lower**: plateau 238 after the free (p90 245) over 1500 calls, against 519 and rising; c4 484 against 685 a worker; c8 pool peak 1 746 against 2 250 | README §Security «Workers start with an empty environment» (one fixed variable, no consumer value); glibc only | `env: { GLIBC_TUNABLES: '…' }` in `pool.ts` |
| d′ | same at 32 KiB | 0 / 0 / 0 | ≈ 31 | warm +6…+11 ms, CPU +22 ms a call (+7 %); plateau 200 (p90 206) over 1500 calls; c4 450 | as d | as d |
| d″ | `glibc.malloc.trim_threshold=0` (also pins the threshold) | 0 / 0 / 0 | ≈ 31 | warm +2.5…+8.7, CPU +10; plateau 225 at 180 calls (long series not run); c4 387 | as d | as d |
| b | `RELEASE_WAIT_MS` 100 → 20 | 67 / 8 (wait ≥ 50) / 67 (67 / 74 / 67) | the waiting call −80 ms (100 → 20); ≈ 5.6 ms avg computed | none measured. Every free that came inside 100 ms came inside 20 (h1 rotation: 118 of 118 ≤ 20 ms; pdf 129 ≤ 10; pptx 10 of 21 ≤ 10, 21 ≤ 20). At 10 ms pptx's 11 would retire; at 50 nothing changes | README §Security «re-read for up to 100 ms», «waits up to the 100 ms» | one constant |
| c | replacement started at the `retire` frame / + template sent to it | 69 / 83 / 69; 67 / 67 / 67 | cold +348 → **+232** / **+163** (−116 / −185 a cold); ≈ 8 / 12 ms avg | two workers alive 5.9 s of a 90 s block (~25 retirements: ~0.24 s each); pool peak 517 / 592 against 456 MiB | none found (in flight + 1 workers still holds: the retiring one holds a call) | pool: spawn (and `template` write) on the retire frame |
| a | line 288 / 320 / 384 MiB | 50 / 31 / 14 retire (68 / 67 / 67) | ≈ 8 / 17 / 24 ms computed | worker peak 482 / 505 / 569 against 453; every bound with B rises by L − 256 (below); at c8 the line does not act (pool 2 252 against 2 250) | `RECYCLE_RSS_BYTES`, README §Security B and every example, §Sandbox template ceilings, ADR-0563 §5 | one constant |
| — | V8 memory-reducer delay 100 ms | 67 / 75 / 67 | 0 | — | — | dropped |

**Line higher (a), the documented numbers** (B ≥ L; all + (L − 256) MiB). README §Security: «256 MiB + H + 3 × (A + R) + Q + S» →
L + …. Its examples: 3 520 / 3 328 / 6 400 → at 320: 3 584 / 3 392 / 6 464; at 384: 3 648 / 3 456 / 6 528. §Sandbox template:
1 765 / 6 292 / 12 328 → 1 829 / 6 356 / 12 392 at 320, 1 893 / 6 420 / 12 456 at 384. The pool's worst case is (calls in flight + 1)
× that.

**What isolated-vm's missing dispose-complete signal costs** (named, not built): the short waits, +5 ms on 18–22 % of rotation
calls (≈ 1 ms a call), and on pdf on 85 % of calls. With b, the 20 ms on a retire it could not prevent.

**Not measured:**
- other glibc versions (the tunables exist since 2.26), musl (ignores them), macOS (another allocator: d does nothing there,
  c and b still apply);
- series longer than 1 500 calls, and workloads other than these six. At d, 128 KiB the margin under the line is 11–18 MiB
  (p90 245, after the free). A workload above it retires as today;
- d under memory pressure, under sustained load above ~10, and at c8 over a long run;
- c combined with d (d leaves almost nothing to replace).

## Is it the layer's? (2026-12-26)

Question (user, 2026-12-26): is d tied to the V8 bridge, so that isotape (the project's own bridge meant to replace isolated-vm)
would make it unneeded? Answered in one hold of 5 min (h4, load 12.5–25.6 within it; the latency columns below are a wall clock under
that load), plus a second lock hold of 44 s for the 1- and 4-thread rows, n 3 (`hold-b.sh` in the tarball; load 13.6 → 9.5): the
first ran 0 and 16 threads only, n 2; the same `no-ivm.mjs` in both. Raw runs: `runs/h4.tar.gz`; tables: `runs/h4-*.md`.
Rerun: `run.sh h4` (`layer.sh`).

**1. Without isolated-vm** (`no-ivm.mjs`). This is plain Node 24.16.0 with no isolate and no addon besides the reading one. It makes
300 `Buffer`s per thread, each 128 KiB–32 MiB (log-uniform), and fills them, keeping 4 alive at a time. «pins» means every 10th
iteration also keeps a 1 KiB buffer. Everything is then dropped, followed by a GC and 1 s of idle:

| threads making them | glibc default: RSS after, MiB | … free in arenas, MiB | mmap_threshold 128 KiB: RSS / free, MiB | wall, default → 128 KiB (median; n 2: the slower run) |
|---|---|---|---|---|
| main thread only | 51–170 | 1–120 | 51 / 1 | 393–446 → 978–1 172 ms |
| 1 worker thread | 148–235 | 84–171 | 65 / 1 | 400–429 → 952–956 ms |
| 4 worker threads | 434–753 | 336–656 | 100 / 2 | 478–483 → 1 169–1 206 ms |
| 16 worker threads | 3 996–5 048 | 3 768–4 819 | 233–235 / 5–6 | 1 276–1 824 → 3 177–8 281 ms |

n is 2 or 3 per cell, pins and no pins together; the full table is in `runs/h4-no-ivm.md`. The retention is glibc's, with no layer
involved. It grows with the number of threads that allocate, one arena each, and the tunable removes it at every thread count.

Price: in this pure-churn pattern, where each buffer is used once, every buffer costs fresh pages. Run by run, wall is 2.2–3.0× at 0–4 threads and 1.7–2.5× at
16, one run 6.7× at load ~25; CPU +29–160 %.
On the real rotation the price measured in §3 is +1–3 % warm. A guest that churns large buffers pays in between; that is not
measured.

**2. Who makes the worker's big mallocs** (`bigalloc.c`, an `LD_PRELOAD` that logs each allocation ≥ 128 KiB with its thread
and backtrace; `bigalloc.mjs` resolves and classifies them; main's build). With the counter in place: 70 and 100 retirements per
1000, as without it.

Only 128 KiB–32 MiB feeds the arenas once glibc's threshold has risen; above 32 MiB is always mmapped and returned.

| per call, 128 KiB–32 MiB | rotation (n 300) | `runCode` alone (n 200) |
|---|---:|---:|
| total | 16.7 MiB, 408 threads in 22 workers | 29.5 MiB, 221 threads in 20 workers |
| isolated-vm's own: its copy of the guest bundle's source per isolate (`ExternalCopyString` ← `CodeCompilerHolder`, 8.6 MiB) | 8.7 (52 %) | 8.7 (30 %) |
| V8 / Node: JSON output buffers, string table, code-cache deserializer, parser, compiler zones, `fs` | 7.2 (43 %) | 20.7 (70 %) |
| ArrayBuffers made by guest code | 0.8 (5 %) | 0 |
| isolated-vm's copies into the isolate, the worker's template bytes | 0 (all > 32 MiB: 70 + 6 MiB a call, mmapped) | 0 |

**3. Verdict** (corrected 2026-12-26 with the manager's reading of isotape's source):
- **Under isolated-vm the mechanism is glibc's.** Plain Node without isolated-vm keeps 84–171 MiB on one thread and 3.7–4.7 GiB on
  16. The tunable takes it to 1–6 MiB there. In the worker it removes the growth, not the rest: ~100 MiB stays free in
  45 arenas (§2 What the retained memory is: 104 at call 600, as main's 96 at a median judgement). isolated-vm adds its own per-isolate copy of the 8.6 MiB source (52 % / 30 % of the bytes
  that feed the arenas) and, inferred, the spread over ~18 threads a worker on the rotation
  (~11 on `runCode`).
- **Under isotape it does not arise.** This comes from reading isotape's code (`a8f09b3`); nothing was measured:
  - with `ptrcomp`, its default feature, V8 brings PartitionAlloc in place of `malloc` / `operator new` for the whole process
    (`crates/isotape-core/src/malloc/partition_alloc.rs`). The V8 and guest half (48–70 % here) does not reach glibc's arenas either;
  - a buffer over 960 KiB gets its own reservation, returned with it (`addresses.rs`);
  - V8's pages are given back by a thread (`kept_pages.rs`).
- What PartitionAlloc itself keeps of what was freed below 960 KiB is not measured.
- An earlier version of this point estimated ~85–170 MiB kept under isotape. That estimate assumed glibc stays and is withdrawn.

Not measured: isotape itself (its RSS over a long series, its retirements at the line); a guest whose own buffers dominate (zip
output here is 5 %).

**Decision** (user, 2026-12-26, verbatim):
- «Мне просто казалось, что в наш пакет выше границы слоя изолейтора, тот, который сейчас изолейт ВН, а позже будет изотейпа,
  знания про такие штуки протекать не должно.»
- «ок» — to the manager's recommendation «не делать ни d, ни b, выводы в backlog с пометкой: переезжает в isotape».

Manager's reading: «изолейт ВН» = isolated-vm, «изотейпа» = isotape. How bytes cross the boundary (copies, memory a process keeps)
is the isolation layer's to decide, not `@riftydev/isolate-host`'s. Neither d nor b is built; the ranking below is the 2026-12-25
sheet as measured.

## 4. Recommendation (ranked)

Superseded by the decision above (2026-12-26): kept as the measured ranking, not as a plan.

1. **d, 128 KiB** (or 32 KiB for margin, at ~+7 % worker CPU). It removes the cause rather than the symptom: retirements at c1 go
   from ~68 to 0 per 1000, and every worker at c4/c8 holds 200 MiB less, where the line never acts. Its own cost is +1–3 % warm.
   One spawn setting; the empty-env sentence in README §Security changes. It is glibc only, and that limit belongs in the README.
2. **b, 20 ms**, with or without d. No retirement added in these series, and the call waiting behind a retirement gains 80 ms.
   The README's 100 ms changes.
3. **c** only if retirements stay common: without d (e.g. musl/macOS), or under workloads above d's plateau. It halves the cold
   (−116 / −185 ms) for +60–136 MiB pool peak during the overlap.
4. **a**: dominated by d. Every bound rises by L − 256 MiB, and it does nothing at 4+ at once.

d + b combine; c is independent of both.
