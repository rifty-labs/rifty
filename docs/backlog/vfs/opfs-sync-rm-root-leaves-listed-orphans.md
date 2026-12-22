---
area: vfs
status: draft
title: OpfsFsSync rmSync('/', recursive) leaves the removed names listed in the root
created: 2026-12-22
why: after a recursive remove of the root, `readdirSync('/')` still lists every removed top-level name (as a file) while `lstatSync` of them (`/a`, `/g` probed) is ENOENT; MemoryFsSync lists nothing
sources: [ADR-0628]
code: [packages/vfs/src/opfs-sync.ts]
---

## Context

Found by an earlier revision of the ADR-0628 mirror differential test (`packages/vfs/src/mirror/mirror.test.ts`,
OpfsFsSync over a stub root; it now mutates only below `/r`), PR speed-vfs-mirror-meta. No match in `docs/backlog`, `docs/process/traps.md`, ADR §Declined
concepts (`grep -rniE "orphan|rmSync\('/'"`).

Probe 2026-12-22, Node v24.16.0 `--experimental-transform-types`, rifty @ ffc8d64e8, `OpfsFsSync` over a
rejecting stub root (sync mirror only): `mkdir -p /a/b`, write `/g`, `rmSync('/', { recursive: true })`:

| backend | `readdirSync('/')` | `lstatSync('/a')`, `('/g')` |
|---|---|---|
| OpfsFsSync | `a` (isFile), `g` (isFile) | ENOENT, ENOENT |
| MemoryFsSync | `[]` | ENOENT |

Same steps under `/p` (`rmSync('/p', { recursive: true })`): `readdirSync('/')` = `[]` on both backends.

No user-action path known: Workbench guests address the store through `ProjectTerminalFsSync` mounts,
never the store root. The ADR-0628 mirror turns itself off on such a tree (owner answers over RPC).
