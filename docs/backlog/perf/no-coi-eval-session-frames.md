---
area: perf
status: draft
title: What async frames cost a no-COI session whose embedder calls runtime.eval is not known closer than ±20 %
created: 2027-01-01
why: from the page's first runtime.eval the page and every command beside it run with async frames on (ADR-0748 §2), and no measure taken told that cost from noise; the +10 % bound on Express CPU is neither confirmed nor refuted
sources: [docs/adr/runtime-js/0748-no-coi-work-carries-its-owner-in-the-async-frame-the-page-s-is-none-of-a-command-s.md, docs/adr/runtime-js/0636-asynclocalstorage-keeps-its-store-across-await-by-a-source-rewrite.md]
code: [packages/workbench/src/workers/no-coi-program-core.ts, packages/io/src/util/async-context.ts, packages/runtime-js/src/builtins/timers.ts]
---

## Context

2026-12-31 … 2027-01-01 (B12): every stand tried on a shared 8-core host failed its own control, `main` against
`main`: cgroup CPU 2787–5825 ms, the Worker thread's CPU by trace −16…+20 % (ADR-0748 §Cost, measures and series).
Instruction counts were not available (`perf_event_paranoid` 4). Those series had a command's server and no
`runtime.eval`; the session that pays, a page serving from `runtime.eval` or a command beside it, was not measured.
What the code adds to each `then`, timer, hold and turn: ADR-0748 §Cost, by reading.

How to take one pair by each measure, and how to serve Express from `sandbox.runtime.eval`: the B12 evidence,
`b12-owner/cost-chromium/README-measure.md` (kept outside the repo with the raw data).

## Question

What do the page's requests, and a command beside the page, cost against the same with frames off, by a measure whose
control is within a few per cent: instructions counted on a host that allows it, or paired runs on the CI runner?
Trigger: either becomes available. If it is past the +10 % bound: a path for an empty frame in `chain`, `bindFrame`
and the io deferrals is the first thing to weigh.
