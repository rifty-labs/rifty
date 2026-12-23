---
area: runtime-js
status: draft
title: "`fork` ignores `execPath`: the module runs in rifty's Node whatever program is named"
created: 2026-12-23
why: "`fork('p.js', [], { execPath: 'other-node' })` runs `p.js` and exits 0 where Node starts that program, or reports ENOENT when it is absent"
sources: [PR-1074, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/child_process.ts]
---

## Context

Found by the review of PR #1074, reproduced 2026-12-23 on main `48a3b5462` in the parity runner
(`kind: 'child-worker'`) against live Node v24.16.0. `p.js` prints `ran` and disconnects:

| `fork('p.js', [], { silent: true, execPath })` | Node | rifty |
|---|---|---|
| `'definitely-absent-exe'` | `'error'` ENOENT, close -2 | `ran`, close 0 |
| `process.execPath` | `ran`, close 0 | `ran`, close 0 |

`fork` calls `spawn('node', …)` and never reads the option. Its `spawnfile` and start errors name `node`
(`spawn node ENOENT` for an absent `cwd`), Node's `process.execPath`.

Dedup: no `execPath` item for `fork` in `docs/backlog`; `child-process-spawn-argv0` is another option.
Owner runtime-js. Trigger: a program forking through another executable (a wrapper such as `tsx` by path).
First step: the table as a failing parity case.
