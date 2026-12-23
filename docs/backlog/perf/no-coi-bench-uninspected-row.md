---
area: perf
status: draft
title: No in-repo row counts a real Chrome's re-parses in the no-COI bench's boot runs
created: 2026-12-23
why: Boot pairs are uninspected so a ratio carries no V8 stack-capture re-parse users never pay; the repo's row proves only which CDP commands a boot sends to a stand-in Chrome, so a real Chrome that re-parsed without them would pass it.
epic: no-coi-composable-sandbox
sources: [PR #1008, tools/perf/no-coi-build/README.md §"Not slower"]
code: [tools/perf/src/no-coi-build-browser.mjs]
---

## Context

`tools/perf/src/no-coi-build-browser.test.ts` ("sends only browser-level commands") boots against a
stand-in Chrome that reports the page and a worker attached, and fails on any command outside
`Target.*` and `Browser.getVersion`, unprompted or in answer to an attach. That no load
of a real Chrome re-parses for a stack (loads with `V8.CollectSourcePositions` ⊃
`V8.ParseProgram`: 0 of 8 per storage, 8 of 8 under Playwright) is PR #1008's count, kept outside
the repo; it rests on V8 turning the capture on only for `Runtime.enable`, `disable`,
`setMaxCallStackSizeToCapture` and a session restore (`v8-runtime-agent-impl.cc`).
