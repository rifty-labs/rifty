---
area: playground
status: draft
title: A path socket in place of `.git/config` (ENXIO) keeps the project closed; git 2.53 just refuses the repository
created: 2027-01-02
why: The panel's first read takes any `VfsError` outside ENOENT/ENOTDIR/EISDIR/ELOOP for a failing disk and fails the open; ENXIO says what the name holds, as ELOOP does, so a stale socket a user's program left locks the project instead of degrading Source Control
user_story: As a developer whose program listened on `.git/config` by mistake, I want the project to open with Source Control degraded so I can remove the socket in the terminal, but today the reload does not open the project.
sources: [review of #2353 (H60, fix manager 2, 2027-01-02), git 2.53.0 probe]
code: [packages/workbench/src/workbench/internal/playground-scm.ts, packages/vfs/src/links.ts, packages/git/src/exact-read-failures.ts]
---

## Context

Read from code on main `bbd24cd9be`, not run in the browser (review of #2353, round 2). A path
socket is a link entry that stays after its process ends (ADR-0660); opening it as a file throws
`VfsError('ENXIO')` (`links.ts:122`). The git facade passes a non-absence read failure on as is
(ADR-0357, `exact-read-failures.ts`). At open, `createPlaygroundScmAdapter` rethrows it:
`isFailingDisk` is any `VfsError` but `ENOENT`/`ENOTDIR`/`EISDIR`/`ELOOP`
(`playground-scm.ts:165`, used at `:279`) → session tools reject → the open fails, as every
damaged repository did before #2353 (`failed-reopen-page-actions-silent.md` for what the page
then offers).

Way in (not run in rifty): `rm .git/config; node -e "require('net').createServer().listen('.git/config', () => process.exit())"`, reload.

git 2.53.0 (Linux, same setup with a real socket):

```
$ git status; echo $?
warning: unable to access '.git/config': No such device or address   (×3)
fatal: unknown error occurred while reading the configuration files
128
```

A refusal of the repository, not a disk failure: by #2353's line it belongs with ELOOP (degraded,
`Retry scm` names it, repair in the terminal). Repair size (estimate, not tried): `ENXIO` in the
list + a row beside the ELOOP rows of `playground-session-tools-owner.contract.test.ts`. Other
codes the VFS throws for a name's content were not swept. Dedup: searched `ENXIO`, `socket`,
`isFailingDisk` in `docs/backlog/` (only `net/path-socket-differences.md`, on `fs.cp`), traps,
§Declined.
