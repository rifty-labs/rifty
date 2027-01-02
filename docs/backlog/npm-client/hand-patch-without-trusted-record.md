---
area: npm-client
status: draft
title: "`npm install` loses an edit by hand in `node_modules` where rifty trusts no record of the tree"
created: 2026-12-31
why: every package is written anew from its tarball, where npm reads the disk and keeps a package of the same version
user_story: As a developer who fixed a line in `node_modules/<pkg>` of a project whose tree was copied in, I want the next `npm install` to keep it, but today the published file is back, without a word
sources: ["D01 (A) of the 2026-12-29 audit", "PR #2224", "PR #2184"]
code: [packages/npm-client/src/installer.ts, packages/npm-client/src/installed-tree-record.ts, packages/npm-client/src/installed-tree-cleanup.ts]
---

## Context

Declared limit (compat "`npm install` over an existing `node_modules`"). rifty trusts `node_modules/.package-lock.json` when
this session wrote it or an install stamp vouches for it (`isProof`); without that `installer.ts` writes every package
anew in the project's own `node_modules`, since an install may have been cut off or a script may not have finished. In the
`node_modules` of a `file:` directory only missing files are written, and the edit stays.

`plain@1.0.0` installed, `node_modules/plain/index.js` edited, another dependency added, `npm install`. npm 11.21.3
(Node v24.16.0) beside rifty, coi and no-coi alike, 2026-12-31, `main` 057bce7d49 and 18887f8d88. The same when the new
dependency's install script fails (exit 6 in both).

| State | npm | rifty |
|---|---|---|
| the record is there | kept | kept |
| another session, the tree stamped | npm has no sessions | kept |
| the package is newer than the record | kept | kept |
| the lock is deleted | kept | kept |
| the record is deleted | kept | **lost** |
| the tree is copied in, record too | kept | **lost** |
| the lock and the record are deleted | kept | **lost** |
| the tree was installed when a Workbench opened the project: no record until the first `npm install` in the terminal | kept | **lost** |

The last row: no other dependency added, COI, `main` d6488c5f3f, 2027-01-01, `reference/hand-patch-after-open/main.txt`, printed by
`probe.spec.ts` and `npm.mts` beside it. After that `npm install` the record is there, and the same edit stays at the next one.

No-COI `toolchain.install` loses the edit in two more states, a second install in a row and a new session:
`scripted-package-taken-away-without-a-host.md`, row 8.

An install cut off leaves the same: it takes the record away before its first change. So does one cancelled while it
writes, unless an install script was to run: then the tree and the record are put back, and the edit stays, as after a
failed script. An edit in `holder`, an update of `tool` stopped at each of 25 changes, then `npm install` in the same
session: kept at the first 3, lost at the other 22 (`main` 18887f8d88; npm not measured).

## Variant 2, tried and not merged

Without a trusted record a package of the same name and version stays and gets only the files it lacks; not one with an
install script, a twin, one behind a link, one whose command is gone; narrowed in review: none stays where an install
script runs again. Three review rounds did not converge: each found a tree `main` puts right and the variant left wrong
without a word.

The code, its red tests and the history are in PR #2224: `git fetch origin pull/2224/head`, commit 8d712d8028
(branch `t3/fix-d01-hand-patch-without-record`); the commit after it takes the code out.

States found; "variant" is the first cut that had the fault, "at 8d712d8028" whether it is closed there. `main` was
run at 18887f8d88, with the branch's tests or a probe.

| State | npm 11.21.3 | `main` | variant | at 8d712d8028 |
|---|---|---|---|---|
| A package of 8,000 files in one install | - | 4 `readdir`; `lacking()` in a `file:` directory: one `exists` a file, 13 `readdir` | 24,007 `readdir`, 6.5 million entries: each file read its directory | closed, 18 `readdir` |
| A file in a package is the user's link to their source | link and source stay | the source is overwritten in `node_modules/<pkg>` (`install-writes-through-link-in-package`), not in a `file:` directory | overwritten in both | closed where the package stays; as `main` where it is written anew |
| `package.json` of a bundled package names another version, or is torn | stays | no trusted record: put back from the tarball, but not in a `file:` directory (below). Trusted record: **removed and not put back**, `edited-bundled-package-erased` | removed and not put back in both | closed |
| The record names another integrity than the lock, same version | put anew whole | the published files are right; a file only the old one had stays | old bytes stay, the new record names the new integrity | closed |
| The record names no integrity, the lock does | put anew whole | as above | old bytes stay | closed |
| An update cut off between a file and its mode (0755) | not measured | `node_modules`: right at each of 39 cuts. A `file:` directory: **the mode is lost** at 2 of 75, and at 2 of 51 of a first install | lost in `node_modules` at 2 of 39 | closed in both |
| An update cut off, then taken back: a file of a bundled package | not measured | `node_modules`: right at each of 39 cuts. A `file:` directory: **the file is gone** at 1 of 75 | gone in `node_modules` at 1 of 39 | closed in both |
| The undo after a failed install script cut off | not measured | the published files are right; a file of the newer version may stay | files of two versions, `package.json` names one | closed but for a file of the newer version at the top of the package (1 of 65 cuts; `main` 8 of 79), and for a script that then runs again over its neighbour (next row) |
| A script adds to a neighbour and runs again | runs none; twice where the directory of the package with the script is gone | once: the neighbour is put anew first | added twice | closed while the package with the script is on disk; **open** where its directory is gone (removed, or an undo cut off), as npm |
| Same version, other bytes in the new lock, and the install failed or was cut off before | after a failed install keeps the old bytes; puts the package anew if the record was made newer than it (`touch`); after a cut not measured | the published files are right | old bytes stay, the record names the new integrity | **open** |
| The package whose script edited a neighbour left the project, the record deleted or the install cut off | the edit stays (after a cut not measured) | the neighbour is put anew | the edit stays | **open**, as npm |

- **Cuts at random** against a clean install, the project's own `node_modules`, with failing scripts. Bytes of a
  version fixed, no script that edits a neighbour: 831 rounds on 8d712d8028 and 857 on `main`, no difference. With
  such a script, 755 rounds: 82 wrong files on 8d712d8028, 73 the last row above, 8 an edit added twice, 1 both; none
  on `main`. Bytes of a version changing: 11 kinds of wrong file on 8d712d8028, none on `main`. `main` leaves only
  extra files.
- **A marker of unfinished packages** (a file in `node_modules` from the first change to the end; what it names is put
  anew) closes no open row. In the same two runs: the same 11 kinds; 69 wrong files, 65 the last row above and 4 an
  edit added twice. It names what the cut install was changing; of the others only the record knew, and that is gone.
  Its price as tried: +42/-8 lines, `installer.ts` 811 of 800 lines, one write and one removal an install, 8 tests of
  `installer-shadow-*` red. One that keeps the whole former record was not tried.
- **In real Chromium**, replica storage: 188 cuts of a first install, 1,317,889 files read back, none partly written;
  the package was partly there in 5 and not yet there in 77. 26 cuts of an update of 2,000 files: never two versions
  together, but only one came in the middle (581 files of the old version left); the rest found a whole tree or none.
  The per-file OPFS layout was not measured.

## Faults of `main` found on the way

Apart from this limit, they stay whatever becomes of it. Run on `main` 18887f8d88.

- A bundled package whose `package.json` names another version or is torn, the record trusted, is removed: `edited-bundled-package-erased`.
- A link of the user in the place of a package's file is written through: `install-writes-through-link-in-package`.
- In the `node_modules` of a `file:` directory an install cut off loses a mode, or a file of a bundled package, for good (the table).

## Worse than this limit: a bundled package in a `file:` directory

The limit above is "the tarball is put back". Here it is not: **files are lost, and the next `npm install` does not bring
them back** (`npm ci` does), exit 0, the package not named. `lib` is a
`file:` directory with `holder` in its own `node_modules`, `inner` (`package.json`, `index.js`, `lib.js`) bundled in `holder`; no
trusted record; `npm install`:

| On disk | npm 11.21.3 leaves | rifty leaves |
|---|---|---|
| `inner/package.json` gone | `index.js`, `lib.js` | `package.json` |
| `inner/package.json` edited, or torn | all three, as they were | nothing |
| edited, and a file of `holder` gone | all three, as they were | nothing |
| edited, and `inner/index.js` gone | `package.json`, as it was, `lib.js` | `index.js`, and after the next install nothing |

The same with the record deleted and with the tree copied in. After an install cut off: by the code, not measured. An undamaged
tree stays whole. Cause: `installer.ts` has `lacking()` pick the missing files before the cleanup; the cleanup then empties the
bundled directory, and only the picked ones are written.

`main` 821a0b47a4, coi and no-coi: `reference/bundled-package-in-file-directory/main.txt`, printed by `probe.mts` beside it. Its
rows "trusted" and "reopened" are `edited-bundled-package-erased`.

Probes, outputs and the marker patch are with the audit's evidence, `d01/` and `d01-a-review/`, not in the repository.

## Question

Worth another try, and by what: a record that outlives a cut install, so that what is on disk is known and not guessed? Or does the
declared limit stay?
