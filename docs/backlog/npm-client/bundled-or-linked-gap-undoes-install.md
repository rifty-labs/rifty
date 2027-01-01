---
area: npm-client
status: draft
title: Without COI a gap in the script of a bundled package or a linked directory undoes the whole install
created: 2027-01-01
why: npm drops an optional package whose script fails and completes the install; for one in another's tarball (`bundleDependencies`) or a `file:` directory rifty still undoes all of it
user_story: As a developer whose dependency carries an optional package that starts a Worker when installed, I want `npm install` to finish without it, but without COI nothing is installed
sources: [docs/public/compat/package-tooling.md, PR #2279]
code: [packages/workbench/src/workers/no-coi-project-command.ts, packages/npm-client/src/install-scripts.ts, packages/npm-client/src/installer.ts, tests/no-coi/no-coi-optional-script-gap-chains.spec.ts]
---

## Context

PR #2279 lets npm drop an optional package that a gap, or the refusal of a later `node`, stopped, where the package has an archive of its
own. At first it did so for every package, and the next command was wrong (measured 2027-01-01 beside npm 11.21.3 on Node v24.16.0;
main = `821a0b47a4`, PR = `28eece6c89`), each row after a first `npm install` that ended `failed` with the gap:

| Then | npm | main | that PR |
|---|---|---|---|
| bundled, its own gap: `npm install` | 0, the package is there | `failed`, undone | `exited 0`, no word, not there |
| bundled, its own gap: `npm install --ignore-scripts` | 0, there | npm's tree | `exited 0`, no word, not there |
| bundled, no gap of its own, refused: `npm uninstall` of the package with the gap | 0, there | npm's tree | `exited 0`, no word, not there |
| a linked directory, its own gap: `npm install --ignore-scripts`, `npm install` | 0, its link is there | `failed`, the link stays | `failed`, the link is gone |

Cause: over the tree a failed bundled package leaves, npm and rifty run nothing of its owner again and write no file of it; right where the script
really failed, wrong where Node's would have passed or it never ran. So both forms keep main's way: the gap undoes the install.

## Acceptance

One command a row does not show it: the 504 rows of #2279's own sweep were clean. The chains (first command × the next ones × the form of
the package) are `tests/no-coi/no-coi-optional-script-gap-chains.spec.ts`; its full run against main has to stay at 0 for both: main has npm's tree
and the change does not; main is loud and the change silent.
