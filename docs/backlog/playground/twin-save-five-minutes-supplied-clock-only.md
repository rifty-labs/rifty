---
area: playground
status: draft
title: Twin delivery's five-minute bound is held by rows on a supplied clock alone
created: 2026-12-31
why: AGENTS §Fidelity wants each property a supplied reading guards to keep one row on the real reading in the blocking gate; the five minutes of `twin-save` never had one
sources: [https://github.com/rifty-labs/rifty/pull/2207, docs/adr/playground/0614-deliver-verified-load-time-twins-through-the-workbench-owner.md]
code: [packages/workbench/src/workers/twin-save.ts, packages/workbench/src/workers/twin-cache-disk.fault.test.ts]
---

## Question

What holds `TWIN_SAVE_TIMEOUT_MS` (ADR-0614: five minutes for a silent disk) on the real clock, when no
gate can wait five minutes and the bound is no knob?

## Context

Found in #2207's review (E04). All in `twin-cache-disk.fault.test.ts`, all on `vi.useFakeTimers`:

- on `main` before #2207 (`03edf5bf6d`): "gives a disk that never answers up at five minutes", the only row;
- since #2207 also: "… at five minutes from the ask, its report included", "answers at five minutes though the
  package has landed…", and the give-up in "neither waits on a disk given up…", "does not wait on a cache given up…".

The rows on the real clock hold the neighbours, not the bound: a write past its report time is waited for,
and closing the project ends the wait. So a real timer that fires late, early or never leaves every row green.

Related, another mechanism: `vfs/replica-spacing-rows-real-clock-gaps.md`.

Dedup: no match in `docs/backlog`, `traps.md` or ADR §Declined concepts (grep `useFakeTimers`, `supplied clock`,
`real clock`, `TWIN_SAVE`, 2026-12-31).

## Challenge

challenge: not run — a factual capture (README §Challenge).
