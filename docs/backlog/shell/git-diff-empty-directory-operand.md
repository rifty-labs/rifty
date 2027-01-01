---
area: shell
status: draft
title: git diff without `--` refuses a directory whose last tracked file went, where the directory is still on the disk, empty
created: 2027-01-01
why: "`git diff --cached --name-only src` exits 128 `ambiguous argument 'src'` where git 2.53.0 lists `src/f.js`"
sources: ["audit 2026-12-29 A24", docs/backlog/shell/reference/git-audit-2026-12-29-b/a24.mts, docs/public/compat/git.md]
code: [packages/shell/src/commands/git.ts]
---

## Context

Audit 2026-12-29 A24, S4. Loud. `src/f.js` and `top.js` committed; `src/` stays on the disk, empty.

| case | command | git 2.53.0 | rifty |
|---|---|---|---|
| `git rm --cached src/f.js`, then the file deleted | `diff --cached --name-only src` | `src/f.js`, 0 | `fatal: ambiguous argument 'src': unknown revision or path not in the working tree.`, 128 |
| same | `diff --cached --stat src` | the stat, 0 | same refusal, 128 |
| `rm src/f.js` (not staged) | `diff --name-only src` | `src/f.js`, 0 | same refusal, 128 |

As git: with `--` (`src/f.js`, 0); `status --porcelain src`; after `git rm src/f.js`, which removes `src/` in both,
both refuse alike; an untracked `src/note.txt` keeping `src/`: both list `src/f.js`.

The same refusal, where git exits 0: `never`, an empty directory without a tracked file ever; an ignored `src/a.log`;
`src` with that file alone left in it. Directories by what they hold, files and links, 43 operands, `rows-diff.mts`,
output `rows-diff.txt`, same folder: refused where git exits 0 in the 10 with no tracked or new file on the disk in them,
as git in the other 33.

`reference/git-audit-2026-12-29-b/a24.mts`, output `a24.txt` (git 2.53.0, Node v24.16.0, main `4622f9a03d`). Where:
`validateImplicitPathspecs`, `packages/shell/src/commands/git.ts`: whether the path is there is read from the status
entries, not from the disk.
