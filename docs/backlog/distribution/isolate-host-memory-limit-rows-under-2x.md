---
area: distribution
status: draft
title: isolate-host rows whose heap or RSS limit may sit closer than 2× to the reading it decides on
created: 2026-12-25
why: The row "the decode thread out of heap" reddened twice in the merge queue because its 48 MiB limit sat at the decode's need (#1528; fix proposed in PR #1545). The same shape, a memory limit chosen near the amount it judges, recurs in other rows. AGENTS.md §Fidelity requires ≥2× from the real reading.
sources: [issue-1528, PR-1545, issue-1502, AGENTS.md]
code: [packages/isolate-host/tests/fs-write-memory-cost.test.ts, packages/isolate-host/tests/limits.test.ts, packages/isolate-host/tests/pool-faults.test.ts, packages/isolate-host/tests/pool-template-faults.test.ts, packages/isolate-host/tests/pool-admission.test.ts, packages/isolate-host/tests/sandbox-acceptance.test.ts, packages/isolate-host/tests/sandbox-faults.test.ts, packages/isolate-host/tests/template-generated.test.ts, packages/isolate-host/tests/url-memory.test.ts, packages/isolate-host/tests/sandbox-abort-table.test.ts, packages/isolate-host/tests/sandbox-destroy-table.test.ts]
---

## Context

AGENTS.md §Fidelity: «a threshold the test chooses sits ≥2× from that row's real reading, both counted from zero». A documented number, such as a README limit or the watchdog's `256 + 3 × memoryLimitMb`, is tested at exactly its value and is outside this rule.

The list below was **read from the code, not measured**. While fixing #1528, PR #1545's author picked rows whose chosen `memoryLimitMb`, heap or RSS limit looks close to the amount it decides on. Line numbers are on `main` `0986082ec1`. Left out: the RSS row of issue #1502, `sandbox-faults.test.ts:1344` "bursts stay on one warm worker" (closed there); `limits.test.ts:89` (#1559: 2e6 small objects, over 145 MiB, died at 128 and completed at 512 here, completed at 128 in #1559; now 7.5e5, needing a limit of 62, at 24 and 256). Rows marked *(documented number)* judge the watchdog formula or the 256 MiB idle line; their ≥2× does not apply to that number, only to the input the row chooses against it.

**The row's own comment or title gives a reading.** These come first:
- `fs-write-memory-cost.test.ts:23/24/35/41/54`: the file header says a write of N bytes needs up to 2N. That is up to 100 MiB for the 50 MiB write refused at 96 (about 1×), against 160 for the fit.
- `pool-faults.test.ts:482` "262 000 one-millisecond intervals at memoryLimitMb 64": about 256 B of guest heap per interval is about 64 MiB at limit 64, so about 1×.
- `sandbox-faults.test.ts:138` "a state its run cannot restore is refused": 60 MiB of state, and 51 MiB of files fit at most in 64. That is 1.2× over the most that fits.
- `url-memory.test.ts:77` "a 100 MB non-ASCII query": a 300 MB href over the 256 MiB heap, 1.1×.
- `sandbox-acceptance.test.ts:1332`: about 52 MiB peak during the run in 80; capture's 40 MiB output allocation exceeds 80.
- `sandbox-faults.test.ts:117` "fill.js": 30 MiB of files (the store keeps its own copy) at limit 64.
- `pool-faults.test.ts:714` "the RSS ceiling sums its calls": 4 × 500 MiB resident at memoryLimitMb 600 *(documented number)*.
- `pool-faults.test.ts:542` "the allowance resets when a worker goes idle": about 700 MiB of growth (70 × 160 pages) against its 256 + 3 × 64 = 448 MiB *(documented number)*.
- `pool-faults.test.ts:686` "memory retained from finished calls…": about 1.5 GiB resident (macOS) left by three calls at limit 1536.
- `pool-faults.test.ts:430` "a worker left holding a big call's memory is recycled": about 620 MiB resident (linux-x64) against the 256 MiB idle line, 2.4× *(documented number)*. Borderline.
- `sandbox-faults.test.ts:457` "a run past timeoutMs ends as timeout": the worker falls under 300 MiB.
- `template-generated.test.ts:332`: about 900 MiB held, about 115 MiB before; the comment itself says "margin 2×".

**No reading in the row; the limit alone looks close**:
- `pool-faults.test.ts:502` "large code is read linearly: 8 MiB runs, 40 MiB ends on its own".
- `pool-template-faults.test.ts:186`: the watchdog read over `rssCeilingBytes([32, 16]) + 32 MiB` *(documented number)*.
- `sandbox-acceptance.test.ts:1264/1269` (memoryLimitMb 80) and `:1752` (RSS over 400 MiB at memoryLimitMb 512).
- `sandbox-faults.test.ts:241` (`oom-capture.js`, 64) and `:716` (the loop of limits 24–96).
- `template-generated.test.ts:246`: limits 140, 160, 180, 256.
- `url-memory.test.ts:61`: a 1e8-character host or query, Node's answer.
- `sandbox-abort-table.test.ts:293`: memoryLimitMb 64.
- `sandbox-destroy-table.test.ts:40`: the sort's heap limit at 64.
- Borderline: `pool-admission.test.ts:154` and `:433` (memoryLimitMb 2048).

## Question

For each row: what is the real reading on each side of its limit, quiet and under load? Count from zero, as in PR #1545's table. Are both sides ≥2× from the limit?

First step: measure quietly, under `/tmp/rifty-heavy.lock`. Start with the rows whose comment already gives a reading near 1×: `fs-write-memory-cost`, `pool-faults:482`, `url-memory:77`, `sandbox-faults:138`. Then fix by the biggest risk, a row's measured distance to its limit, and use a bigger input where no limit meets both sides. A row that is already ≥2× leaves the list with its reading recorded. For a row marked *(documented number)*, only the input it chooses against that number is measured and moved; the number itself stays.
