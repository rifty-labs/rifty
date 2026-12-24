---
area: perf
subsystem: kernel
status: draft
title: ADR-0090 — kernel worker pre-warm pool (amortize spawn latency; gated on a measured spawn spike)
created: 2026-06-08
why: pre-warm pool is the biggest spawn-latency lever but build is gated on a measured spawn spike (inflection gate, CLAUDE.md) — design now, build later
user_story: As a dev spawning processes, I want `spawnKernelWorker` to claim a pre-warmed idle worker instead of paying full cold-spawn latency, but today there is no pool — every spawn cold-starts SAB/port alloc; build is parked behind a measured spawn spike
sources: [perf-audit pre-warm/§5, adr-plan A/ADR-0090, ADR-0011]
---
## Context
New runtime mechanism layered on spawnKernelWorker: pool state, SAB/port pre-allocation, idle-evict teardown, isSabIpcSupported capability-gating, claim/init handshake. rule4 (>100 LOC / >2 files). Auditor corrected verdict's proposed "ADR-0083" → 0090.
## Options / Next
1-2 never-executed warm workers; identity bound only at claim/init time (preserves ADR-0011 "own realm per process"). Record the conditional/measured-need gate (measured-need gate — CLAUDE.md "inflections are not stops"): design recorded now, build conditioned on a measured spawn spike. Per-spawn env diff is the independent companion lever.
## Reversibility
IRREVERSIBLE — rule4 (>100 LOC / >2 files). Does not supersede ADR-0011. GATE: build conditioned on measured spawn spike (inflection gate, CLAUDE.md). No decision subagent. PARKED until the gate fires.

Measured 2026-12-23: `perf/node-process-start-segments.md` (285–750 ms per Node start by load, all but ~40 of it before anything program-specific).

Measured 2026-12-24 (production build, 13 starts each, load average up to 69) over a kernel Worker whose graph is behind
`import()`: one spare Worker takes a process from 193 to 96 ms and a thread from 200 to 91; idle it holds
4.3–5.4 MB (PSS). A spare serves its own realm's starts only: the owner's (terminal lines), not a
program's children.
