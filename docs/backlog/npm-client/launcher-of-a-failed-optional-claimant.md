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
| `esbuild` + optional needing `esbuild-wasm`, its preinstall exits 1, a clean install (the holder survives) | none | `esbuild` |
| t-fail: `zz-tool` + optional needing `aa-tool`, its preinstall exits 1 | none | none |
| b: `sass-embedded` + optional needing `sass`, its preinstall exits 1 | none | none (D07) |

Where a third package names the claimant as an optional peer, npm keeps the command, and rifty gives it to another
(before D07 too; from the generated forms of `reference/launcher-claimants`, one npm run per form):

| form | npm | rifty |
|---|---|---|
| c + such a package for `sass` | `sass` | `sass-embedded`; a required package whose script runs `sass` fails the install, npm's passes |
| `esbuild`, or `aa-tool`, + such a package for `esbuild-wasm`, or `zz-tool`; the optional package fails its script; the second install | `esbuild`, `aa-tool` | `esbuild-wasm`, `zz-tool` |
| `rollup` + such a package for `@rollup/wasm-node`; the tarball of the optional package fails | `@rollup/wasm-node` | `rollup` |
| `aa-tool` + such a package for `zz-tool`; the tarball of the optional package fails; the second install | `aa-tool` | `zz-tool` |

The package comes back by `npm install --ignore-scripts`. `plain`, required, and `zz-x-command`, optional, have the command `plain`, the second's `install`
exits 1; a program runs `npm install`, then the shell `npm install --ignore-scripts` (rifty without COI, `main` 4fa6782312; 5 runs of both, the same
each time, 2027-01-02): npm gives the command to `plain`, rifty to `zz-x-command`, and after one more `npm install` both are so still. A rifty gap in that
script, where Node passes it, ends the same: `optional-script-gap-undoes-install`, case 2, also for the order of the names.

Where a claimant went in `preinstall`, npm has the launcher on the survivor while other packages' `install` and
`postinstall` run, and drops it at the end of the install. rifty chose the holder before the scripts:

| a claimant went in `preinstall` | npm, during the scripts | rifty |
|---|---|---|
| b: a twin (`sass`, `@rollup/wasm-node`) | the survivor | the twin, still on disk: the command runs |
| the optional package itself has the command (`bin: { sass }` beside `sass-embedded`; `rollup` likewise), and comes before the survivor by path | the survivor | none: a required package whose script runs the command fails the install, npm's passes |
| t-fail: the holder went with the optional package, no twin | the survivor | none, the same |

ADR-0633 §Decision, divergences bullet: "When a claimant goes, npm also drops the launcher and links a
survivor on its next install, the first by path; rifty links at once, and the holder stays if it is among
the survivors." Its measured histories remove a claimant between installs; a claimant that goes with a
failed optional package within one install is not named. In
`tests/integration/npm-twin-launchers.parity.test.ts`, the rows `the survivor of a failed optional
claimant: a tarball fails`, `tool: a tarball fails`, `esbuild: the holder survives` and `tool: the holder
survives` pin today's answer for forms c, t-tar, esbuild and t-rev-fail and go red when it changes (the last,
`the optional package removed`, pins the declared ADR-0633 case). Whether to follow npm here or declare it is open.

All claimants, failures and commands at once, rifty at a base commit and at the tree beside npm:
`docs/backlog/npm-client/reference/launcher-claimants/table.mjs` (`table.out`: D07 over 821a0b47a4).

Reproduction: `pnpm vitest run tests/integration/npm-twin-launchers.parity.test.ts`.
