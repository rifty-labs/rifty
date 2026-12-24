---
area: runtime-js
status: draft
title: a same-realm `spawn('node', …)` child fails a missing script as Node does
created: 2026-08-28
why: the same-realm fallback writes the internal `VfsError` stack for a missing script where Node prints `Cannot find module '<path>'`
user_story: As a dev whose script spawns `node <file>` that may be missing, I want Node's `Cannot find module` failure, but today the same-realm route leaks rifty's internal error class
sources: [docs/backlog/runtime-js/reference/no-coi-degradation-probes.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/runtime-js/src/builtins/child_process.ts]
---

## Context

Probe, 2026-12-09,
head d2b9c7119, vitest (same-realm `spawn('node', ['nope.js'])`):

```
rifty: exit 1, stderr "VfsError: ENOENT: <cwd>/nope.js\n    at MemoryBackend.readFile (…"
node 24.16.0: exit 1, stderr "…Error: Cannot find module '/tmp/nope.js'" (code MODULE_NOT_FOUND)
```

`execScript` (`child_process-exec.ts`) reads `args[0]` with `readFileBytesSync`
and its catch writes the raw stack, for any missing script.
