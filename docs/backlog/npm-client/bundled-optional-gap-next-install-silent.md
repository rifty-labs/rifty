---
area: npm-client
status: draft
title: After a gap the next `npm install` is silent about a missing optional package of another's tarball
created: 2027-01-01
why: without COI the first install ends `failed` with the gap, the repeated one `exited 0` without a word, and the package Node would have is not there
user_story: As an agent whose first `npm install` ended `failed`, I run it again and take its exit code 0 for success, but the optional package its dependency carries is not installed, and the program that needs it fails with `Cannot find module`
sources: [docs/public/compat/package-tooling.md, PR #2279]
code: [packages/npm-client/src/installer.ts, packages/workbench/src/workers/no-coi-project-command.ts, tests/no-coi/no-coi-optional-script-gap.spec.ts]
---

## Context

Measured 2027-01-01 in Chromium beside npm 11.21.3 on Node v24.16.0; main = `821a0b47a4`. A required package carries an optional one
in its tarball (`bundleDependencies` and `optionalDependencies`), whose `install` starts a `worker_threads.Worker`: Node passes it, without COI
it is a gap.

| Command | npm | main | PR #2279 |
|---|---|---|---|
| `npm install` | 0, the package is there | `failed` with the gap, the install undone | `failed` with the gap, the package is not there |
| then `npm install` | 0, there | the same again | **`exited 0`, no word of it, not there, `node_modules/.package-lock.json` names it** |
| then, after the first, `npm install blank` | 0, there | the same again | **the same** |
| then, after the first, `npm ci` | 0, there | exit 1: there is no lock | `failed` with the gap, not there |

Cause: the tree after the first command is the one npm leaves when such a script fails, and over that tree npm too runs nothing the second time
and names the package in its record. With a script that exits 1 npm, main and the PR agree after each of the four, file by file. What differs is that
Node's script would have passed, and nothing remembers that a gap stopped it. An optional package with a tarball of its own is not silent: its
script runs again and each install ends with the gap.

What tells of it, in rifty and in npm after a script that failed alike: `npm ls --all` has `UNMET OPTIONAL DEPENDENCY` (rifty: with the npm
of the image), `npm explain` finds nothing, `require` throws `Cannot find module`. One line of npm's rifty does not print, from the third install on:
`npm verbose shrinkwrap failed to load node_modules/.package-lock.json missing from node_modules: …`, at `--loglevel verbose` alone.

The sweep of PR #2279 (504 rows) ran one command a row and could not see this: an acceptance of what an install leaves needs pairs of commands.

Pinned as a known difference: `the next command: bundled` in the spec.
