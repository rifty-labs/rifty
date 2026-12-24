---
area: runtime-js
status: draft
title: "`process.argv0` is `rifty`, so a warning's hint names a command nobody typed"
created: 2026-12-23
why: "Node ends a process warning with (Use `node --trace-warnings ...`); rifty prints `rifty --trace-warnings`, and the shell has no `rifty` command"
sources: [ADR-0026, ADR-0345, PR-471]
code: [packages/runtime-js/src/builtins/machine-identity.ts:52]
---
## Context
Node takes the hint's name from `process.argv0`. Live v24.16.0: `node`; rifty: `rifty`, on every host.
Pinned: `node-streams-differential` `p4`, `isolate-host/tests/stream-core` `E3`, `wpt-dom`
`RIFTY_HINT`. Compat: isolate-host.md "Identity".

Split from `process-versions-node-honesty` (closed: ADR-0345 correction 2026-12-23).
