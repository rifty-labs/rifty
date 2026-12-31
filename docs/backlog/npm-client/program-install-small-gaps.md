---
area: npm-client
status: draft
title: "`npm install` from a program: the not-saved warning reaches it"
created: 2026-12-24
why: the warning that browser storage did not keep the packages is written after the exit code, when the program's npm is gone
user_story: As a developer whose scaffolder installs in a full browser storage, I want to be told that a reload loses the packages, but today only a typed install says so
sources: [docs/adr/distribution/0650-rifty-npm-first-the-original-npm-answers-the-rest.md]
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
- A directory with files at `node_modules/.bin/<command>` of a package of the registry: npm 11.21.3 replaces it on the
  first install and leaves it when up to date; rifty's install fails (`EISDIR`, `ENOTEMPTY`) and keeps the files.
- A file of the user's at `node_modules/.bin/<command>` of a package of the registry that is up to date (npm 11.21.3,
  2026-12-31): npm leaves it. rifty puts its link there; where the package lacks the file of the command and has an
  install script, the second `npm install` puts the package there anew and the user's file goes, nothing in its place.

## Next

The warning goes where the program's user looks, without making each install wait for storage.
