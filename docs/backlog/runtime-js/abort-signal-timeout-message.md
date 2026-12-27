---
area: runtime-js
status: draft
title: "`AbortSignal.timeout()` ends with the browser's text"
created: 2026-12-27
why: "the reason reads `signal timed out` (Chromium), Node's `The operation was aborted due to timeout`; a test that expects `aborted` in the message fails, a log reads otherwise"
sources: [docs/public/compat/process.md]
code: [packages/io/src/abort-signal-patch.ts]
---

## Context

vitest 5.1.2 in the Workbench, Chromium, 2026-12-27: `expect(fetch(url, { signal: AbortSignal.timeout(50) })).rejects.toThrow('aborted')`
passes on Node 24.16 and fails here. `name` (`TimeoutError`) and `code` (23) are Node's. The reason is the browser's own
`DOMException`, given to whoever reads `signal.reason`; an `AbortSignal.any()` over it has the same one.
