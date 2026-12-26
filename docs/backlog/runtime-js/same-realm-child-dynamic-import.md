---
area: runtime-js
status: draft
title: "`import()` in a CommonJS same-realm child bypasses rifty's loader"
created: 2026-12-23
why: A file child's `import()` is the host realm's own, so it answers the host's builtins and cannot find the child's files
sources: [docs/public/compat/process.md, PR-1024]
code: [packages/runtime-js/src/builtins/child_process-exec.ts]
---

## Context

Found by the review of PR #1024, reproduced 2026-12-23 in the in-process parity runner (`patchesSharedRealm`).
`spawn('node', [resolve('c.cjs')])`, `d.mjs` beside it exporting `'own file'`:

```js
const r = require('os');
import('node:os').then((m) => console.log(m.default === r, m.default.hostname() === r.hostname()));
import('./d.mjs').then((m) => console.log(m.default), (e) => console.log(e.code));
```

| host | output |
|---|---|
| Node v24.16.0 | `true true`, `own file` |
| rifty, same-realm child | `false false`, `ERR_MODULE_NOT_FOUND` |

The review saw the first row for `os`, `fs`, `events`, `path` and `util`. Children with a Worker route
(Workbench) load through rifty's loader; not measured here. In a browser without a Worker route the
engine's own `import()` answers (not measured).

Dedup: `same-realm-child-relative-fs` (fs paths), `function-constructor-passed-import-base` (Function
bodies). Owner runtime-js. Trigger: a CommonJS program using `import()` as a same-realm child.
First step: that program as a failing parity case.
