---
area: runtime-js
status: draft
title: "`node --watch` is refused, so a dev script without nodemon does not start"
created: 2026-12-27
why: "`\"dev\": \"node --watch server.js\"` is Node's own replacement for nodemon; rifty exits 1 before the program runs"
user_story: As a developer of a small server, I want `node --watch server.ts` to serve and restart on a save as in Node, but today it exits 1
sources: [docs/public/compat/process.md, "ecosystem survey 2026-12-26 at d6eca04747, Chromium COI Workbench"]
code: [packages/runtime-js/src/internal/node-option-table.ts, packages/runtime-js/src/internal/node-command-line.ts]
---

## Context

Node v24.16.0, `node --watch a.mjs`, the file rewritten while it waits:

```
run 1
Completed running 'a.mjs'. Waiting for file changes before restarting...
Restarting 'a.mjs'
run 2
Completed running 'a.mjs'. Waiting for file changes before restarting...
```

`node --watch server.ts` (an HTTP server) serves in Node. rifty, exit 1:

```
node: Not implemented: node.option.--watch (node --watch: rifty cannot deliver what this option changes)
```

`node server.ts` without the option serves in rifty.

Dedup: compat ❌ row of `node` options, no item. No match in traps or §Declined concepts.
