---
area: npm-client
status: draft
title: An install where nobody runs scripts takes away an optional package whose script has run
created: 2027-01-01
why: the package was there and its script had run; after an edit of package.json the next open of the project leaves it out, healthy and without a word, and the first sign is `Cannot find module`
user_story: As a developer who ran `npm install` in the terminal, I want the packages it installed to be there when I open the project again, but today an optional one with an install script is gone
sources: [docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/table.mts, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/probe.spec.ts, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/works.spec.ts, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/main.txt, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/prototypes.txt, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/copied-tree.txt, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/toolchain-install.no-coi.spec.ts, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/toolchain-install-main.txt, docs/backlog/npm-client/reference/scripted-package-taken-away-without-a-host/toolchain-install-pr-2359.txt, docs/adr/playground/0635-a-project-opens-without-its-packages-and-the-user-restores-them.md, docs/public/compat/package-tooling.md, PR #2327, PR #2359]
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
| the Workbench opens the project again | gone; `healthy`, no issue, no line with its name on the console | there; `degraded`, the refusal is the issue |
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

And an open does not get that far. ADR-0635: "An old `node_modules` is replaced at the installer's `beforeLink`".
`prepareEnsure` (`owner-package-state.ts`) marks the tree for it, and the acquisition does not vouch for the tree it hands over:
"A claim handed over is of a tree something else may have changed since" (`package-acquisition-authority.ts`).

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

## The question above it

"When a project opens, the Workbench changes the tree without a word and stays healthy." ADR-0635: "An old `node_modules` is
replaced at the installer's `beforeLink`: everything resolved, fetched and checked, only writes left. An install that fails
before that, at open or in the terminal, leaves the old tree."

Two files: npm's record, `node_modules/.package-lock.json`, and rifty's install record, `node_modules/.rifty-install-stamp.json`.
Today an open replaces the tree where the install record is gone (rows 2, 6 and 7), or where `package.json` (row 3) or
`package-lock.json` (`refused-rename-onto-tree-drops-record.md`, `npm install` with nothing to do) has changed since the install; npm's
record is not asked. Where the install is refused, the tree stays (row 5).

| item | what happens | what the user sees | how often | what it runs into |
|---|---|---|---|---|
| 1. `../playground/structured-execution-diagnostics.md`, `reference/ensure-output-unseen/` there | a warning of the install at open is written and goes nowhere | "DevTools console 0 messages"; "the terminal nothing until typed" | not measured | "ADR before `ready`": a new owner-to-page mechanism |
| 2. `refused-rename-onto-tree-drops-record.md` | with COI a call that leaves `node_modules` as it is (`mkdir -p node_modules`, `touch`, a refused rename) drops the install record, `.rifty-install-stamp.json`; the next open replaces the tree, the user's edits in it are gone. Of 34 calls after which Node has its tree `.rifty-install-stamp.json` is gone at 20 (`reference/calls-that-leave-the-tree-drop-the-record/main.txt`). Three attempts were not merged | `healthy` | not measured | ADR-0261; after a cut npm the same `mkdir` of `node_modules` is what brings the package back at the next open |
| 3. this item, optional | a package whose script has run is gone after an edit of package.json; one call of each, before that, worked in 15 of 15 | `healthy`, no issue, no line with its name, skipped platform packages aside | an optional one in 21 of 187 (not a random sample) and 4 of 192 lock files; in 16 and 2 one that goes when put alone into a Vite project; the projects themselves were not run | ADR-0635, and npm's record, `node_modules/.package-lock.json`, is not asked in `refusal()`; no-COI: only that npm's record is not asked |
| 4. `hand-patch-without-trusted-record.md`, `reference/hand-patch-after-open/` | the tree installed at an open has no `node_modules/.package-lock.json`; an edit by hand in a package is lost at the first `npm install` in the terminal; npm keeps it | exit 0, the lines of any `npm install`, none of the edit | not measured | whether the tree installed at an open gets npm's record: ADR-0635 "Its own are `node_modules` and the install claim" (the claim is `.rifty-install-stamp.json`), ADR-0261 "This is not a `node_modules` content hash" |
| 5. this item, required | all is there, and the install is refused after an edit of package.json | `degraded`, the refusal | such a package in 70 of 187 (not a random sample) and 17 of 192 lock files; none of them was run | ADR-0635, and npm's record, `node_modules/.package-lock.json`, is not asked in `refusal()`; no-COI: only that npm's record is not asked |
| 6. `pnpm-tree-replaced-at-open.md` | after `pnpm install` the next open puts rifty's tree in place of pnpm's; 14 paths not as on Node, with a dependency added 21; an edit in a package does not load ("none, Node: loads"), its file stays in `node_modules/.pnpm`; a file of one's own, `node_modules/mine.txt`, is gone ("absent, Node: there") | `healthy`; the next `pnpm install`: exit 0, "Already up to date", and the 14 stay | not measured | ADR-0635, and the install record, `.rifty-install-stamp.json`, is gone after `pnpm install` |
| 7. `install-record-visible-in-node-modules.md`, `reference/scripted-package-taken-away-without-a-host/copied-tree.txt` | with COI the `node_modules` of another installed project, `a`, is copied over the project's own: `cp -r a/node_modules .`, typed in the terminal or by a program's `execSync`, ends with exit 0, the edit and the package of `a` are there and the install record, `.rifty-install-stamp.json`, is gone; after the next open the edit and the package of `a` are gone. `fs.cpSync` of the same: ok, both are there, the install record gone too; after the next open both are gone. By `spawn` of `cp`, no shell: the install record stays, and both are there after the open too. By `fs.promises.cp`: ok, both are there, the install record stays, and both are there after the open too | `healthy`, issues 0 | not measured | ADR-0261, ADR-0307 |
| 8. `hand-patch-without-trusted-record.md` by another way: no-COI `toolchain.install`, no open; part 2 of `reference/scripted-package-taken-away-without-a-host/toolchain-install-main.txt` | a file of a package without a script, changed by hand in an installed project, is the published one again after the second of two installs in a row, after one in a new session, and after one in a copy of the project (`fs.cpSync`, `cp -r`); after the first install in the same session it is as changed. npm keeps it in each, a new session aside, which npm does not have; `npm install` typed in the terminal keeps it in all but the copy. With PR #2359 (held, draft) the same for a package with a script under `ignore-scripts=true`, its file changed by its `postinstall` (`reference/scripted-package-taken-away-without-a-host/toolchain-install-pr-2359.txt`); on `main` that install is refused and the file stays | `resolves`, nothing on `stderr` | not measured | ADR-0635; `hand-patch-without-trusted-record.md`. `toolchain.install` does not hand `keptTree` to the installer and in these projects (no package substituted) leaves no record of the tree, `node_modules/.package-lock.json`: by the code, not checked by a run |

Row 8 is printed by `reference/scripted-package-taken-away-without-a-host/toolchain-install.no-coi.spec.ts`: on `main`, and on the branch of PR #2359 for its output.

The question: when an open replaces `node_modules`, what does it go by, and is the user told? Three answers, and which of the eight
rows each settles by what was measured:

- (a) The open trusts npm's record, `node_modules/.package-lock.json`. Settles none by what was measured: no such open was run.
  Prototype 1 is not that: it asks the file while an install is resolved, and left the optional package of this item gone at a
  Workbench's open. The tree installed at an open has no such file (`reference/hand-patch-after-open/main.txt`).
- (b) The tree is replaced, and the user is told. Settles none by what was measured: not run. It is about rows 2, 3, 6 and 7, where an open
  changes the tree and the user sees `healthy`. In row 5 all is there, and the user sees `degraded`, the refusal, today. A warning of
  the install at open goes nowhere today (row 1).
- (c) As now. Settles none: all eight stay as in the table.

## Beside it

Dedup: `bundled-install-scripts-without-a-host.md` is about scripts inside another's tarball that did not run;
`tree-record-damaged-or-of-another-project.md` about reading the record. Nothing on this in `docs/process/traps.md` or
`docs/adr/README.md` §Declined concepts (searched: lifecycle, install script, record).

## Next

Owner npm-client with the Workbench. Trigger: the answer to the question above.
