---
area: npm-client
status: draft
title: An install where nobody runs scripts takes away an optional package whose script has run
created: 2027-01-01
why: the package was there and its script had run; after an edit of package.json the next no-COI `toolchain.install` leaves it out, with one warning, and the first sign is `Cannot find module`
user_story: As a developer who ran `npm install` in the terminal, I want the packages it installed to be there after `toolchain.install`, but today an optional one with an install script is gone
sources: [docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/keeps.txt, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/table.mts, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/probe.spec.ts, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/works.spec.ts, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/main.txt, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/prototypes.txt, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/copied-tree.txt, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/toolchain-install.no-coi.spec.ts, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/toolchain-install-main.txt, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/toolchain-install-pr-2359.txt, docs/adr/playground/0635-a-project-opens-without-its-packages-and-the-user-restores-them.md, docs/public/compat/package-tooling.md, PR #2327, PR #2359]
code: [packages/npm-client/src/install-packages.ts, packages/npm-client/src/project-tree.ts, packages/npm-client/src/installed-tree-record.ts, packages/workbench/src/workers/owner-package-state.ts, packages/workbench/src/workers/no-coi-toolchain-install.ts]
---

## Context

D85, S2. Found in the review of PR #2327. Nobody runs scripts in `install()` without `scripts`: the Workbench's own
install when a project opens (`ensure`), the no-COI `toolchain.install`, an embedder's call. Older than PR #2316: the same at
6fbe4324a0, its parent on `main`.

Runs: `main` d6488c5f3f, Node v24.16.0, Linux x64, npm 11.21.3, a local registry, Chromium of Playwright 1.60; output in
`main.txt`. `<ref>` = `docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host`; set `TMPDIR` first.

`npm install` in the terminal installs a registry package with a `postinstall`, the script runs. Then package.json gets a
`description`, and an install where nobody runs scripts follows (`<ref>/probe.spec.ts`, `<ref>/probe.no-coi.spec.ts`):

| | the package is optional | the package is required |
|---|---|---|
| the Workbench opens the project again, `main` before 2027-01-02 | gone; `healthy`, no issue, no line with its name on the console | there; `degraded`, the refusal is the issue |
| the same since (`keeps.txt`: "opened again: there, healthy, said 0"; the open installs nothing over a tree that stands, ADR-0635 Corrections) | there, its script ran once; `healthy` | there, its script ran once; `healthy` |
| no-COI `toolchain.install` | gone; one warning on the sandbox's `stderr` | there; the install is refused |

npm and rifty's terminal keep such a package and do not run its script again, of a registry package; the script of a
`file:` directory npm runs at every install (`optional-directory-script-without-a-host.md`).

`table.mts`, 84 forms: how the package is asked for, whether its script ran, what changes; each in three sessions, by whether
the tree's record is trusted. npm keeps the package and runs nothing in 660 steps. Here it is taken away in 126, in 63 of them
its script had run (the others: after `npm install --ignore-scripts`); gone since an earlier step in 360; the whole install
refused in 174, in 87 of them its script had run, 96 of them beside an optional directory with a script.

## How often

`frequency.mts`: lock files with a registry package that has an install script and that rifty neither substitutes, nor
patches, nor refuses as native, nor takes for another `os`:

| lock files | optional | required | with an optional one that is there after `npm install` and gone at the next open |
|---|---|---|---|
| this repository, 192 | 4 | 17 | 2 |
| GitHub, 187: the first answers of a code search for locks with `express`, not a random sample | 21 | 70 | 16 |

The last column: each of the 26 optional `name@version` of both samples was put into `optionalDependencies` of a Vite
project and run through `probe.spec.ts` with the npm registry. 15 were there, then gone: `@parcel/watcher`, `core-js`,
`protobufjs`, `sharp`, in every version sampled. 11 the terminal's `npm install` already left out. `works.spec.ts`, with
COI, each of the 15 in the same Vite project, `npm install` in the terminal, then one call of the package, not its whole
API: "one call of each package works: 15 of 15" (`works-node.sh`, the same calls on Node: 15 of 15). Not looked at: no-COI, the
required ones, the projects themselves.

## Where the truth is

npm's record of the tree, `node_modules/.package-lock.json`: "which packages are there as their install scripts left them"
(`installed-tree-record.ts`). The decision does not have it: `refusal()` (`install-packages.ts`) goes by the
script alone, while the tree is resolved; the record is asked later, by `finishedPackages`.

An open over a tree that stands no longer installs (ADR-0635 Corrections, 2027-01-02); over no tree there is no such package.
What is left is `toolchain.install` and an embedder's `install()`.

## Tried, not merged

Two prototypes, `prototype-1.diff` and `prototype-2.diff` over `main`; `prototypes.txt`. In a browser only the first was
run, by the two probes above.

| `table.mts summary`, 1008 steps where nobody runs scripts | `main` | 1: trust the record in `refusal()` | 2: refuse if the removal would take anything |
|---|---|---|---|
| npm keeps it and runs nothing; here taken away | 126 | 42 | 0 |
| the same; here gone since an earlier step | 360 | 192 | 0 |
| npm keeps it and runs nothing; here the install is refused | 174 | 138 | 660 |
| the same packages as npm | 24 | 312 | 24 |
| worse than `main` | | 0 | 720 |
| steps of the terminal not as on `main`, of 336 | | 0 | 0 |

1. The 42 are those of another session that does not know the tree to be whole. no-COI, in the same sandbox: the package
   stays. The Workbench: it is gone as before, for the reason above. A hole of its own (`hole.mts`): with the package's
   command deleted it is put there anew, its script does not run, and nothing says so.
2. It refuses where `main` installs.

PR #2327 (`optional-directory-script-without-a-host.md`) opens this loss where `main` refuses the install: 540 steps of that
item's table. With prototype 1 under it 108 are left, all of them `npm ci`, which puts every package there anew.

## The question above it — answered 2027-01-02

The owner's decision (verbatim in ADR-0635 Corrections): an open leaves a `node_modules` that stands as it is, as on a machine;
the user installs. It installs only where there is none, or an empty one. What became of the eight rows, measured on the head
of that change (lane rows `tests/browser-unit/open-keeps-existing-tree.spec.ts`, `pnpm-tree-kept-at-open.spec.ts`,
`npm-cut-kept-at-open.spec.ts`):

| item | now |
|---|---|
| 1. `../playground/structured-execution-diagnostics.md` | narrower: a warning of the open's install goes nowhere where the open still installs, a project with no `node_modules` |
| 2. `refused-rename-onto-tree-drops-record.md` | the open keeps the tree ("opened: the edit there, mine.txt there", 9 of 9 calls, its `keeps.txt`); the loss moves to the next bare `npm install` typed (`"edit":false,"mine":false`, 7 of 7 states where the record no longer vouches) |
| 3. this item, optional | COI: gone, the package there after the open (`keeps.txt`); no-COI `toolchain.install`: stays |
| 4. `hand-patch-without-trusted-record.md` | not touched |
| 5. this item, required | COI: gone, `healthy`, the package there (`keeps.txt`); no-COI `toolchain.install`: stays |
| 6. the pnpm item (deleted) | gone: the tree `pnpm install` left stays, as on Node (`pnpm-tree-kept-at-open.spec.ts`) |
| 7. `install-record-visible-in-node-modules.md` | the open keeps the copy (`reference/open-after-copy/keeps.txt`: 12 of 12 ways); as 2, the next bare `npm install` writes its packages anew |
| 8. `hand-patch-without-trusted-record.md` by `toolchain.install` | not touched |

## Beside it

Dedup: `bundled-install-scripts-without-a-host.md` is about scripts inside another's tarball that did not run;
`tree-record-damaged-or-of-another-project.md` about reading the record. Nothing on this in `docs/process/traps.md` or
`docs/adr/README.md` §Declined concepts (searched: lifecycle, install script, record).

## Next

Owner npm-client: the no-COI `toolchain.install` rows. A typed `npm install` over a tree without a trusted record (rows 2
and 7): a separate step.
