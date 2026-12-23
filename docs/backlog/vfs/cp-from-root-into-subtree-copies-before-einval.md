---
area: vfs
status: draft
title: cpSync('/', dst-under-root) copies before refusing, with an EINVAL naming a '//' path
created: 2026-12-22
why: a recursive copy of the root into its own subtree mutates the store (all of `/` copied into `/x`) and then throws EINVAL naming `//x`: for `src` `/` the subtree check compares against the prefix `//` and misses; recursion passes the unnormalized `//name` and trips one level down
sources: [ADR-0628]
code: [packages/vfs/src/memory-backend.ts, packages/vfs/src/opfs-sync.ts]
---

## Context

Found while triaging an ADR-0628 mirror differential-test failure (PR speed-vfs-mirror-meta). No match in
`docs/backlog`, `docs/process/traps.md`, ADR §Declined concepts (`grep -rniE "subtree|ERR_FS_CP_EINVAL"`).

Probe 2026-12-22, Node v24.16.0 `--experimental-transform-types`, rifty @ ffc8d64e8; tree `/a/b/f`,
`cpSync(src, dst, { recursive: true })`, MemoryFsSync and OpfsFsSync (stub root) identical:

| src → dst | throws | tree after |
|---|---|---|
| `/` → `/x` | `EINVAL: //x` | `/a/b/f` + `/x/a/b/f` (copied) |
| `/` → `/a/n` | `EINVAL: //a` | `/a/n` created |
| `/a` → `/a/b/n` | `EINVAL: /a` | unchanged |

A non-root source is refused before any write; a root source is not.

## Question

Node's answer for `fs.cpSync('/', '<dir>/x', { recursive: true })` (error code/message, whether anything is
written first) is not measured here — record it against real Node before choosing the fix. No user-action
path known (guests reach the store through `ProjectTerminalFsSync` mounts, not its root).
