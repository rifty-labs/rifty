---
area: runtime-js
status: draft
title: "`fs.cp*` answers another code than Node when a directory meets a non-directory inside the tree it copies"
created: 2027-01-02
why: "82 of 288 cells differ (at the top 0 of 144): `cpSync` with a `filter` says EEXIST where Node says ENOTDIR, `cp` and `promises.cp` say EISDIR where Node says ERR_FS_EISDIR (not `recursive`) and name `t/sub` where Node names `t` (`recursive` + `errorOnExist`), and two `cpSync` forms succeed where Node refuses or the other way round"
sources: [docs/backlog/runtime-js/reference/fs-cp-directory-onto-non-directory/probe.mjs, docs/backlog/runtime-js/reference/fs-cp-directory-onto-non-directory/main.txt, docs/backlog/runtime-js/reference/fs-cp-directory-onto-non-directory/file-onto-empty-directory.mjs, docs/backlog/runtime-js/reference/fs-cp-directory-onto-non-directory/file-onto-empty-directory.txt, PR #2347]
code: [packages/runtime-js/src/builtins/fs-cp/copy-paths.ts]
---

## Context

Review of #2347 (E81): `fs.cpSync` with a `filter` and `fs.promises.cp` of a directory onto a file. `<ref>` =
`docs/backlog/runtime-js/reference/fs-cp-directory-onto-non-directory`.

`node <ref>/probe.mjs` (after `pnpm --filter @riftydev/isolate-host build`), `main` 3b44a6bb6e, 2027-01-02: one program in
an isolate (`runCode`, the isolate's main process) and in Node v24.16.0 (a child `node -e`, one a cell). {`cpSync`, `cp`,
`promises.cp`} × {no filter, `filter: () => true`} × {a directory onto a file, a file onto a directory, a directory onto
a link to a file}, at the top (`s` onto `t`) and inside a tree (`s/sub` onto `t/sub`, `t` a directory) × the 8 sets of
{`recursive`, `force`, `errorOnExist`}, each given. `main.txt`: "82 of 288 cells differ (at the top 0 of 144)". Inside a
tree:

| way | clash | options | Node | rifty |
|---|---|---|---|---|
| `cpSync`, `filter` | a directory onto a file or a link to one | `recursive`, all 4 | `ENOTDIR: not a directory, lstat '<base>/…/t/sub/f'` | `EEXIST: file already exists, lstat '<base>/…/t/sub'` |
| `cpSync`, `filter` | a file onto a directory | `recursive` + `force`, 2 | `ok` | `EISDIR … copyfile` |
| `cpSync` | a directory onto a file or a link to one | `recursive`, all 4 | the process ends: `terminate called after throwing an instance of 'std::filesystem::__cxx11::filesystem_error'` | `EEXIST` |
| `cpSync` | a file onto a directory | `recursive` | `EINVAL` | `ok` |
| `cpSync` | a file onto a directory | `recursive` + `force`, 2 | `EINVAL` | `EISDIR` |
| `cpSync` | a file onto a directory | `recursive` + `errorOnExist` | `EINVAL` | `ERR_FS_CP_EEXIST` |
| `cp`, `promises.cp`, either | each of the three | `recursive` + `errorOnExist` | `ERR_FS_CP_EEXIST` of `t` | `ERR_FS_CP_DIR_TO_NON_DIR` / `ERR_FS_CP_NON_DIR_TO_DIR` of `t/sub` |
| `cp`, `promises.cp`, either | each of the three | not `recursive`, all 4 | `ERR_FS_EISDIR` | `EISDIR` |

`file-onto-empty-directory.txt` (a file onto an empty `t/sub`, `recursive`): `cpSync` with `force: false` rifty `ok` and
`t/sub` as it was, Node `EINVAL`; `cpSync` with a `filter` and `force: true` Node `ok` and `t/sub` the file, rifty
`EISDIR` and `t/sub` as it was.

Open #2347 changes this walk (`copy-paths.ts`); the probe is run again after it merges.

Dedup: `fs-async-option-corners.md` has the not-recursive `ERR_FS_EISDIR` / `EISDIR` (its last row);
`fs-generated-sequence-divergences-from-node.md` has the file onto a directory of `cpSync` without a filter (rifty
`EISDIR`, Node `ENOTSUP`, macOS) and Node's own end there (macOS; here Linux, the same); `fs-cp-filter-dir-onto-nested-dangling-link.md`
a dangling link in the target. The other rows: not in backlog. Compat `fs.md` row "`copyFileSync` / `renameSync` /
`cpSync`" lists "directory ↔ non-directory" among its path checks before writing; it now names this record. Nothing in `docs/process/traps.md` or `docs/adr/README.md` §Declined concepts
(searched: cp, ENOTDIR, EEXIST).

## Next

Owner runtime-js. Trigger: a program that tells the clash by its code.
