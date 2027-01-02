---
area: npm-client
status: draft
title: "`package-lock=false` is ignored: the lock is read and written all the same"
created: 2026-12-31
why: npm neither reads nor writes package-lock.json under `package-lock=false`; rifty does both without a word
user_story: As a developer whose `.npmrc` has `package-lock=false`, I want `npm install` to leave no lock, but today one appears, and one that is there is changed
sources: [docs/public/compat/package-tooling.md, "PR #2145 reviews"]
code: [packages/workbench/src/glue/npm-config.ts, packages/npm-client/src/installer.ts, packages/npm-client/src/installer-bin-claims.ts, packages/npm-client/src/installed-tree-record.ts]
---

## Context

Oracle: npm 11.21.3. The setting from an `.npmrc`, `npm_config_package_lock` or a flag:

- `install` and `uninstall` leave the lock as it is, damaged too; `npm ci` reads it all the same;
- with no lock on disk the tree starts from `node_modules`; with one, though unread, npm does not look at
  `node_modules` and asks for each version anew (`Shrinkwrap.reset` sets `loadedFromDisk` by the file alone);
- `node_modules/.package-lock.json` is written each time.

rifty ignores it from a file or the environment, in the terminal, at the open of a project and in no-COI `toolchain.install`;
`--no-package-lock` is refused by name.

### Work that is there

PR #2145 did it up to 38fb2b5848 (in the branch's history) and took it out again. Its parity rows
(`npm-install-settings.parity.test.ts` there) hold. Four rounds of review each found one more transition
where what stood in `node_modules` before was read from the wrong place: npm's record, else the unread lock,
else nothing, where npm reads the disk. Left at that commit, each run beside npm 11.21.3, on 38fb2b5848 and
on main (6812e6bc14), 2026-12-31:

| Case | npm | main | 38fb2b5848 |
|---|---|---|---|
| A. Off; an install of a new version is cut after its first step, which removes the record; `npm install` again | what left is gone | as npm | exit 0; packages that left, what they needed and their commands stay |
| B. `cmdb` installed with a lock; off: `cmda`, then `cmdb@2`, both with the command `shared`; on again, `npm install` | `shared` is `cmdb`'s | as npm | exit 0, `shared` is `cmda`'s |
| C. Lock deleted, `node_modules/.bin` or a nested `node_modules` now a link; `npm uninstall` or `npm install` | exit 0 | exit 0 | exit 1, `EUNSAFEREMOVAL`. With the lock there main refuses too (`linked-directory-gaps`) |
| D. The record replaced by an older one, then off, `npm uninstall tool` | clean | clean | a dependency and a command stay |
| E. An unread lock with a number for `resolved` of a link (`"link": true`), no record | exit 0 | exit 1 | exit 1 (exit 0 where it is a package's) |
| F. Off, no lock; `node_modules/lib`, a link to `../lib`, nobody asks for; `npm install` | exit 0, the link stays | as npm | exit 1 each time, `Missing target in lock file` |
| G. Off, no lock; a package put in by hand; `tool` leaves package.json; `npm install` | `tool` and what it needs stay | they go | they go |

"Off" is `package-lock=false`. On main the setting is ignored, so there A, B, D, F and G are installs with a lock.

A was run by deleting the record, not by a cut; a review saw the same of `npm uninstall` cancelled right after that
step (a dependency stays for good), so "the next one finishes it" of the compat row does not hold there. The fault
row of that branch hides A: in `npm-replaced-packages.parity.test.ts` the filter `isAsked` leaves `lone` and `under`
out, and its comment says npm leaves them. It does not there: the row changes a version, and then npm removes both.
(npm leaves them where package.json only lost a name.)

F and G have one cause: the record is out of date, npm's tree comes from the disk without `resolved`, and
`fillBareEntries` (`install-tree.ts`) has npm read it again as a lock, which loses a link's target and what nobody
asks for.

## Question

Where does the installer learn what stood before? Reviews point at the disk, as npm: Arborist's `loadActual`, in
the bundle and used for an install without a lock, takes the record while it is valid and reads `node_modules` else. By
reading the code, with no prototype: one source for A, B, D and E; C is open, and F and G are of that very way
through the disk: the second reading as a lock has to keep all of the tree. A record that is always written and
the only source does not cover A (the install removes it first), C and D, and trees earlier riftys made at an open
have none. Two things to settle first:

1. A package the user put into `node_modules`: npm removes it, rifty keeps it (compat row "`npm install` over an
   existing `node_modules`"). The disk does not tell it from a leftover. — owner: user
2. What reading `node_modules` costs in OPFS where there is no valid record. — owner: agent, a measurement

Readers of the record that a change of when it is written reaches: `owner-package-state.ts` (a bare first install
replaces the tree unless there is one), `install-stamp-authority.ts`, `no-coi-twin-preparation.ts`,
`dep-snapshot-application.ts`, `npm-registries.ts`, `readInstalledLock` of `tools/shadow-registry` (runtime
bindings after a reload). An install without scripts, as at an open, writes none today.

Beside it: `command-owner-without-a-lock`, `tree-record-damaged-or-of-another-project`.
