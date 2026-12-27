---
area: runtime-js
status: draft
title: Vitest 3 with `--pool=vmForks` hangs without COI
created: 2026-12-27
why: the command never ends and prints no reason, where Vitest 5 ends by name (`v8.setFlagsFromString`)
user_story: As a developer with Vitest 3 and `pool: 'vmForks'`, I want the run to work or to end with a reason, but today it hangs
sources: [docs/public/compat/vitest.md, docs/adr/runtime-js/0639-process-memoryusage-reads-measured-memory-the-tab-or-the-isolate.md]
code: [packages/runtime-js/src/builtins/loud-members.ts]
---

## Context

Chromium, no COI, 2026-12-27, vitest 3.2.7 with `vite ^7`, `main` `a15f96105c` with #1716 merged in
locally: `npx vitest run --pool=vmForks` was stopped after 80 s. The cause was not examined.

Known on the same path: without COI `process.memoryUsage()` throws (ADR-0639 §4), and tinypool's child
calls it in its answer for each file, so the default pool hangs after the first file as well. With that
call bypassed `forks` and `singleFork` pass. Look at `vmForks` after both are settled, `v8.setFlagsFromString`
being a named refusal since then.
