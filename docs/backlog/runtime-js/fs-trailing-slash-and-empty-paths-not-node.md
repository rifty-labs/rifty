---
area: runtime-js
status: draft
title: WASI `path_*` calls drop a trailing slash and take an empty path or a NUL, where Node refuses
created: 2026-11-30
why: a WASI guest's `unlink('dl/')` removes the link where Node refuses; a program relying on that error is misled
sources: [PR-494, PR-733]
code: [packages/runtime-wasi/src/syscalls/path-resolve.ts]
---

## Context

Found by review round 3 of PR #494 (main `e7bdee0f3`). Its trailing-slash rows went to Node's
answers in PR #733, its empty-path rows (`fs.promises` `readFile`/`writeFile('')`: `ENOENT`) in PR
one-path-walk (vfs `askedPath`: the empty path is `ENOENT` for every call; parity
`fs/link-walk-matrix` `missing ""` rows). Left:

WASI (PR #733 review round 2, live `node:wasi` 24.16.0, same on 2026-12-23): `path_unlink_file('dl/')`
with `dl -> dir` is `ENOTDIR` (54) and keeps the link; rifty removes it (0). No row yet: the
`path-uvwasi.test.ts` harness has no unlink op.

2026-12-23 (PR #1211 review, live `node:wasi` 24.16.0, `target.txt` a file): `resolveAt` drops the slash and
reads `''` as the base directory, so every `path_*` call shares it. Node → rifty:

| Call | `target.txt/` | `''` | `nx\0y` |
|---|---|---|---|
| `path_filestat_get`, `path_open` | 54 → 0 | 28 → 0 | 28 → 44 |
| `path_rename` (old name) | 54 → 0 | 28 → 28 | 28 → 44 |
| `path_create_directory` | 20 → 20 | 28 → 20 | 28 → 0 |
| `path_link` (old name) | 54 → 63 | 28 → 63 | 28 → 63 (in the new name) |

2026-12-29 (review of ADR-0741 point 5): the Workbench owner (`OwnerVfsAuthority.symlinkSync`) takes a link whose target is empty
or holds a NUL; the page refuses that entry and its session ends. `fs.symlink` refuses both before; WASI's `path_symlink`: not run.

Owner: runtime-wasi (`resolveAt`). Trigger: a program relying on this error. Compat: `wasi.md` row `path_link`.

Dedup (2026-11-30): «trailing slash», «empty path» in titles, `code:` and traps: no item.

## Challenge

challenge: 2026-11-30 — none (finding capture; README §Challenge)
