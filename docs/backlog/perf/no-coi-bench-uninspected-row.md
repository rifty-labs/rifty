---
area: perf
status: draft
title: No in-repo row proves the no-COI bench's boot pairs run with no inspector attached
created: 2026-12-23
why: Boot pairs are uninspected so a ratio carries no V8 stack-capture re-parse users never pay; a later change that sends a session-level `Runtime.enable` (or attaches to a target) brings the capture back and no row goes red.
epic: no-coi-composable-sandbox
sources: [PR #1008, tools/perf/no-coi-build/README.md §"Not slower"]
code: [tools/perf/src/no-coi-build-browser.mjs]
---

## Context

`bootUninspected` drives Chrome with browser-level CDP only (`Target.*`, `Browser.getVersion`).
The proof that no load re-parses for a stack is PR #1008's trace probe (loads with
`V8.CollectSourcePositions` ⊃ `V8.ParseProgram`: 0 of 8 per storage, 8 of 8 under Playwright),
kept outside the repo; `tools/perf/src/no-coi-build-browser.test.ts` covers the CDP socket and the
run deadline, not which commands a boot sends.
