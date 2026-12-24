---
area: npm-client
status: draft
title: "`npm install` from a program: the not-saved warning reaches it, and a flag takes `true` or `false` as npm's"
created: 2026-12-24
why: the warning that browser storage did not keep the packages is written after the exit code, when the program's npm is gone; `--force false ms` asks the registry for a package `false`
user_story: As a developer whose scaffolder installs in a full browser storage, I want to be told that a reload loses the packages, but today only a typed install says so
sources: [docs/adr/distribution/0650-rifty-npm-first-the-original-npm-answers-the-rest.md]
code: [packages/workbench/src/workers/npm-install-route.ts, packages/workbench/src/glue/npm-shell-command.ts]
---

## Context

- COI: the package authority answers an install before the stamp is saved (`presentTerminal`), so the
  prompt does not wait for storage. `npm: WARNING: … NOT durable` comes later. A typed command still has its
  terminal; the npm process of a program has read `exit` and ended. Read in the code, not run.
- `npm install --force false ms`, `--prefer-offline true ms`: npm 11.21.3 installs `ms` alone (nopt: a flag
  takes a following `true` or `false`); rifty takes the word as a package and fails with 404.
- `npm install ms -C=third`, and `--prefix` given twice: npm 11.21.3 takes `third`, and the last one; rifty
  refuses both as an unsupported flag.
- `npm install --prefix none` with nothing to install and no such directory: npm exits with 254, rifty with 1.

## Next

The warning goes where the program's user looks, without making each install wait for storage. The words
`true` and `false` after an install flag are its value, as `takeIgnoreScripts` reads them.
