---
area: npm-client
status: draft
title: A command whose claimant leaves with a failed optional package keeps its launcher in rifty, npm drops it
created: 2027-01-01
why: npm 11.21.3 leaves no `node_modules/.bin/<command>` when a claimant of the command goes with a failed optional package in the same install; rifty links the survivor — an undeclared difference in which command runs
sources: [docs/adr/npm-client/0633-npm-ranges-are-node-semver-s-and-a-shared-command-follows-npm-s-reify.md, tests/integration/npm-twin-launchers.parity.test.ts]
code: [packages/npm-client/src/installer.ts, packages/npm-client/src/installer-bin-claims.ts, packages/npm-client/src/install-packages.ts]
---

## Context

Found by audit item D07 (the PR that makes a failed optional package's `sass` twin lose its command). Two
packages in one `node_modules` claim one command; one of them is only in the tree for an optional package,
which fails in this install: its tarball does not download, or its install script exits non-zero.

Measured 2027-01-01: npm 11.21.3 (`tools/node-parity-runner/fixtures/npm/vendor/npm-11.21.3.tgz`), Node
v24.16.0, local registry, 3 npm runs per form, identical; rifty at the D07 head, one run.

| form | npm `.bin/<cmd>` after | rifty |
|---|---|---|
| c: `sass-embedded` + optional needing `sass`, its tarball fails | none | `sass-embedded` |
| t-tar: `zz-tool` + optional needing `aa-tool`, its tarball fails | none | `zz-tool` |
| t-rev-fail: `aa-tool` + optional needing `zz-tool`, its preinstall exits 1 (the holder survives) | none | `aa-tool` |
| t-fail: `zz-tool` + optional needing `aa-tool`, its preinstall exits 1 | none | none |
| b: `sass-embedded` + optional needing `sass`, its preinstall exits 1 | none | none (D07) |

While other packages' `install` and `postinstall` run, npm has the launcher on the survivor and drops it at
the end of the install. rifty chose the holder before the scripts:

| a claimant went in `preinstall` | npm, during the scripts | rifty |
|---|---|---|
| b: a twin (`sass`, `@rollup/wasm-node`) | the survivor | the twin, still on disk: the command runs |
| the optional package itself has the command (`bin: { sass }` beside `sass-embedded`; `rollup` likewise) | the survivor | none: a required package whose script runs the command fails the install, npm's passes |
| t-fail: the holder went with the optional package, no twin | the survivor | none, the same |

ADR-0633 §Decision, divergences bullet: "When a claimant goes, npm also drops the launcher and links a
survivor on its next install, the first by path; rifty links at once, and the holder stays if it is among
the survivors." Its measured histories remove a claimant between installs; a claimant that goes with a
failed optional package within one install is not named. In
`tests/integration/npm-twin-launchers.parity.test.ts`, the rows `the survivor of a failed optional
claimant: a tarball fails`, `tool: a tarball fails` and `tool: the holder survives` pin today's answer for
forms c, t-tar and t-rev-fail and go red when it changes (the fourth, `the optional package removed`, pins
the declared ADR-0633 case). Whether to follow npm here or declare it is open.

Reproduction: `pnpm vitest run tests/integration/npm-twin-launchers.parity.test.ts`.
