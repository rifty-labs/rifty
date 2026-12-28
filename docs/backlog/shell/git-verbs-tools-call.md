---
area: shell
status: draft
title: "git answers the verbs and flags simple-git and lint-staged call"
created: 2026-12-23
why: some answers are wrong with status 0, and a tool trusts them; `rev-list` and others are missing
sources: [docs/backlog/shell/reference/child-git-npm-evidence.md]
code: [packages/shell/src/commands/git.ts]
---

## Context

Evidence §git verbs. A flag git has and rifty lacks must refuse by name, in every verb.
`rev-parse --abbrev-ref heads/main` and `tags/v1` keep the prefix git drops; with a tag named as the
branch git answers `heads/main` for `HEAD`, rifty `main` (PR #1226 review). Then the missing verbs.

An option git itself does not have is answered with git's words and 129 in `status`, `init`,
`commit`, `tag`, `mv`, `clone`, `push` and before the verb (`_git-options.ts`); the other verbs
refuse it by name with 128.

git is no file on `PATH`, so a tool that looks for the file first misses it: `npm version patch`
bumps the version, commits nothing and warns `the git command was not found` (Workbench, 2026-12-23).

`jest -o` (jest-changed-files 30.5.2) runs in Workbench. `git ls-files --other --modified --exclude-standard -- .`
also serves `--watch`. `npx jest --watch` itself stops before it asks git: `Failed to start watch mode` (`runtime-js/parcel-watcher-wasm-ceiling`).
