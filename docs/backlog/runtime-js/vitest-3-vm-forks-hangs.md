---
area: runtime-js
status: draft
title: Vitest 3 hangs without COI, in its default pool and in `vmForks`
created: 2026-12-27
why: before #1716 it exited 1 on a `TypeError` as the pool was made; since then the pool starts, and the command never ends and prints no reason, where Vitest 5 passes in `forks` and ends by name in `vmForks` (`v8.setFlagsFromString`)
user_story: As a developer with Vitest 3, I want `npm test` to work without cross-origin isolation or to end with a reason, but today it hangs and prints nothing
sources: [docs/public/compat/vitest.md, docs/adr/runtime-js/0639-process-memoryusage-reads-measured-memory-the-tab-or-the-isolate.md]
code: [packages/runtime-js/src/builtins/loud-members.ts]
---

## Context

Chromium, no COI, 2026-12-27, vitest 3.2.7 with `vite ^7`, `npx vitest run --pool=vmForks`:

- before #1716 (`a15f96105c`): exit 1 after 12.5 s, `Right-hand side of 'instanceof' is not an object`;
- with #1716: stopped after 80 s. The cause was not examined.

`npm test` (`forks`), the same day, with #1716: stopped after 70 s, both outputs, sent to files, empty.

Known on the same path: without COI `process.memoryUsage()` throws (ADR-0639 §4), and tinypool's child
calls it in its answer for each file, so the default pool hangs after the first file as well. With that
call bypassed `forks` and `singleFork` pass. Look at `vmForks` after both are settled, `v8.setFlagsFromString`
being a named refusal since then.
