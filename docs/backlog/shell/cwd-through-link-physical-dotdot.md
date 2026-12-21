---
area: shell
status: draft
title: After `cd` through a link, file paths resolve `..` physically and `pwd -P` prints the real path, as in bash
created: 2026-12-09
why: `cd ln; cat ../top` reads the link's sibling in rifty, the target's sibling in bash — a silent wrong file
sources: [docs/adr/vfs/0596-symbolic-links-and-permission-bits-in-the-vfs.md]
code: [packages/shell/src/shell.ts, packages/shell/src/commands/cd.ts, packages/shell/src/commands/pwd.ts, packages/runtime-js/src/internal/node-entry-path.ts]
---

## Context

Found by PR #733 cross-review round 1. GNU bash 5.2.21 (WSL Linux, `bash --noprofile --norc -c`)
vs rifty `Shell.run` over `MemoryFsSync` (branch `t3/vfs-modes-links`), 2026-12-09, same tree
`/w/top` = `T`, `/w/real/top` = `R`, `/w/ln -> real/sub`, cwd `/w`:

| after `cd ln` | bash | rifty |
|---|---|---|
| `cat ../top` | `R` (kernel `..` of `real/sub`) | `T` |
| `pwd` | `/w/ln` | `/w/ln` |
| `pwd -P` | `/w/real/sub` | `/w/ln` |
| `cd ..; pwd` | `/w` (logical) | `/w` |

The shell joins `cwd + rel` lexically (`joinPath`), so the link view never sees the `..`.
A child spawned with `cwd` through a link (PR #911 review R6, 2026-12-18): Node v24.16.0
`spawnSync(node, ['-e', 'console.log(process.cwd())'], {cwd: 'lnk'})` (`lnk → real/dir`) prints
`<root>/real/dir` (getcwd), `PWD` untouched
(`/home/user/rifty-npm-pnpm-research/shell-scripts/review-r6/probe-cwd.nk9u/probe.log`). rifty
gives the child the lexical join (`buildChildExecutionPlan`, `runtime-js/src/internal/node-entry-path.ts`,
same on main 8b0711b6f): its `process.cwd()` is `<root>/lnk`. Seen through a sh child: its relative
`exec node ../up.cjs` ran the root's `up.cjs` until the sh Worker chdirs (PR #911,
`review-r5/browser-pwd-red.log`); a node child's `process.cwd()` itself not yet probed in rifty.
A node entry spawned or typed from such a cwd (`node ../up.cjs`): rifty runs the root's `up.cjs`,
Node `real/up.cjs` — declared, pinned `runtime-js/src/internal/node-entry-path.test.ts`.
A `#!` node file started from such a cwd (PR #938): a spawn, a `sh -c` line (`exec`, `shell:true`)
and a typed one with `-S` words run in the physical cwd (its `process.cwd()` as Node); typed
without `-S` words the host's node gets the logical cwd — declared, row «a node file started from a linked cwd»
(`tests/integration/shell-started-once.test.ts`).

Owner: shell. Trigger: a script/agent working inside a linked dir (pnpm `node_modules/<pkg>`)
with `..` paths. Compat: shell.md «Shell file execution» ⚠️.

Dedup (2026-12-09): «pwd -P», «logical», «physical», «cd» + link in backlog titles/`code:`, traps,
ADR declined concepts: no item.
