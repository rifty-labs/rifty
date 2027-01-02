---
area: npm-client
status: draft
title: "`npm install` from a program: the not-saved warning reaches it"
created: 2026-12-24
why: the warning that browser storage did not keep the packages is written after the exit code, when the program's npm is gone
user_story: As a developer whose scaffolder installs in a full browser storage, I want to be told that a reload loses the packages, but today only a typed install says so
sources: [docs/adr/distribution/0650-rifty-npm-first-the-original-npm-answers-the-rest.md, docs/backlog/npm-client/reference/directory-command-place/probe.mts]
code: [packages/workbench/src/workers/npm-install-route.ts, packages/workbench/src/glue/npm-shell-command.ts]
---

## Context

- COI: the package authority answers an install before the stamp is saved (`presentTerminal`), so the
  prompt does not wait for storage. `npm: WARNING: … NOT durable` comes later. A typed command still has its
  terminal; the npm process of a program has read `exit` and ended. Read in the code, not run.
- A bare `npm install` without a `package.json`, typed or not: npm makes the directory of `--prefix` and an empty
  lock, then exits with 254 (ENOENT; 0 with `--ignore-scripts`). rifty makes neither; it says "no dependencies to
  install", exit 0, and without COI exits with 1. With COI it also warns that `package.json` changed. A directory
  with only `node_modules/` (npm 11.21.3, 2026-12-31): npm writes `node_modules/.package-lock.json` too, same text.
- `--prefix` through a symlink: without COI `ELINK`, exit 1; with COI it installs and says that the install
  record is not saved. npm installs into the target.
- `npm --prefix ms install ms` in a fresh directory: npm drops the word that is its own prefix and exits with
  254; rifty installs `ms`.
- `npm config get registry --workspace=one` (`--workspaces` too): npm exits with 1, `ENOWORKSPACES`; rifty prints
  the registry. Found by a review of #1712.
- The title of a running npm in `ps`: `npm run dev -- --watch` is `npm run dev --watch` in npm, `npm run dev` here;
  `npm run dev --prefix .` is `npm run dev` in npm, `npm run dev .` here (`npmTitle`). The same review.
- What stands at a command of a package of the registry, `node_modules/.bin/<command>` (npm 11.21.3, 2026-12-31).
  `installed-tree-undo.ts:89` (`discard`), `installer.ts:677-679` and `682-684`, and `linkBinsWith` for such a package take
  it away without a look at whose it is.
  - First install, eleven places of `tests/integration/npm-command-place.parity.test.ts`. The package lacks the
    command's file: npm leaves a file, a directory and a link that stand there; rifty takes them away, exit 0, nothing
    in their place; a directory with files, no script in the install: `ENOTEMPTY`, it stays. The file is there, a
    directory with files at the command, no script: npm puts its link there, rifty fails with `ENOTEMPTY`.
  - A script of any package of the install is enough for that directory to go: `ghost` (`bin: { a: 'none.js' }`, no
    script) beside `file:libs/d` with a `prepare`, `mine` in `.bin/a/x`, `npm install`: npm leaves it, in rifty it is gone.
  - The next install, the package lacks the file: as the first. The package up to date, its link replaced by the user,
    `npm install; rm node_modules/.bin/a; echo mine > node_modules/.bin/a; npm install`: npm leaves `mine`, rifty puts
    its link there. A directory with files instead of `mine`: npm leaves it; rifty fails and keeps it, or, beside
    `file:libs/d` with a `prepare`, puts its link there.
  - Of a `file:` directory without the command's file. A link of the user's to nothing at the command: npm's first
    install leaves it, the second takes it away; rifty (`install()`, with a script or without) leaves one past the
    directory (`../nowhere`) and takes one into the directory itself (`../d/none.js`) away at the first
    (`reference/directory-command-place/`, `main` a2e57ba5bf). The command was of another package or directory, which
    leaves or whose next version has no such command, no script: npm takes its link away, rifty leaves it.
  - A file of the user's at the command, the directory has the command's file and a `postinstall` that exits 3, first
    install (the same `main.txt`): npm `exit 3, .bin/a ../d/cli.js, node_modules: d`; rifty's `npm` shell command in Node
    `exit 3, .bin/a mine, node_modules: empty`.

## Next

The warning goes where the program's user looks, without making each install wait for storage.
