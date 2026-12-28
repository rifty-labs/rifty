---
area: runtime-js
status: draft
title: Vitest 3 without COI hangs after its first file, for want of `process.memoryUsage()`
created: 2026-12-27
why: without COI `process.memoryUsage()` throws (ADR-0639 §4); tinypool's child calls it in the answer for each file, so the answer is never sent and Vitest waits for it with no word of the reason
user_story: As a developer with Vitest 3, I want `npm test` to end with its report, but today on a page without COI it stops after the first file and waits for ever
sources: [docs/public/compat/vitest.md, docs/adr/runtime-js/0639-process-memoryusage-reads-measured-memory-the-tab-or-the-isolate.md]
code: [packages/runtime-js/src/builtins/memory-usage.ts]
---

## Context

vitest 3.2.7, `vite ^7`, tinypool 1.1.1, Chromium without COI, #1726 with #1716 (`50804da14a`), 2026-12-27.

- `npm test`, `--pool=forks`: `RUN`, `✓` of the first file, then nothing (stopped after 40 s).
- `--pool=vmForks`: `RUN` and the line on `--experimental-vm-modules`, then nothing.

No error of the child is lost here. Node 24.16.0 with a preload whose `process.memoryUsage` throws the same
does the same in `forks`, `threads` and `vmForks`: `RUN`, `✓`, no reason, no end. The path, the same in both
(traced by `uncaughtExceptionMonitor` in the child): `tinypool/dist/entry/process.js` `onMessage` calls it in
the `try` and again in the `catch`; the second throw goes to `throwInNextTick`; Vitest's own
`uncaughtException` listener takes it and reports it to the parent, which prints such errors only at the end
of the run. The end waits for the answer.

With `process.memoryUsage` giving `NaN` in the child `vmForks` ends by name, exit 1 in 4 s:
`TypeError: SourceTextModule is not a constructor`. `forks` and `singleFork` then pass.

## Next

What `process.memoryUsage()` gives without COI is the user's to decide (asked 2026-12-27). After it: a no-COI
acceptance row for Vitest 3.
