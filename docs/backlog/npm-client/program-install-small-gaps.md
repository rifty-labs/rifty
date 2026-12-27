---
area: npm-client
status: draft
title: "`npm install` from a program: the not-saved warning reaches it, and a flag takes `true` or `false` as npm's"
created: 2026-12-24
why: a program misses the storage warning after npm exits, and `--legacy-peer-deps true` skips the root postinstall hook
user_story: As a developer whose scaffolder installs in a full browser storage, I want to be told that a reload loses the packages, but today only a typed install says so
sources: [docs/adr/distribution/0650-rifty-npm-first-the-original-npm-answers-the-rest.md]
code: [packages/workbench/src/workers/npm-install-route.ts, packages/workbench/src/glue/npm-shell-command.ts, packages/workbench/src/glue/npm-scripts.ts]
---

## Context

- COI: the package authority answers an install before the stamp is saved (`presentTerminal`), so the
  prompt does not wait for storage. `npm: WARNING: … NOT durable` comes later. A typed command still has its
  terminal; the npm process of a program has read `exit` and ended. Read in the code, not run.
- `tests/integration/fixtures/npm-beside-rifty.ts`, npm 11.21.3 vs rifty COI (90b1b7f3ca), root
  `postinstall: echo hook-ran`. With `npm install --legacy-peer-deps true` or `--force true`, only npm
  runs the hook. With `--force=helper@1.0.0` both add helper, only rifty runs it. All exit 0.
  Both install only ms for `--force false ms`. With `--prefer-offline true ms`, npm installs ms and rifty fetches true (404).
- `npm install ms -C=third`, and `--prefix` given twice: npm 11.21.3 takes `third`, and the last one; rifty
  refuses both as an unsupported flag.
- A bare `npm install` without a `package.json`, typed or not: npm makes the directory of `--prefix` and an empty
  lock, then exits with 254 (ENOENT; 0 with `--ignore-scripts`). rifty makes neither; it says "no dependencies to
  install", exit 0, and without COI exits with 1. With COI it also warns that `package.json` changed.
- `--prefix` through a symlink: without COI `ELINK`, exit 1; with COI it installs and says that the install
  record is not saved. npm installs into the target.
- `npm --prefix ms install ms` in a fresh directory: npm drops the word that is its own prefix and exits with
  254; rifty installs `ms`.

## Next

The warning goes where the program's user looks, without making each install wait for storage. Package
selection and root scripts agree with npm on which words are flag values.
