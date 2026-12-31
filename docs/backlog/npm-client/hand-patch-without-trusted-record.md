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
anew, since an install may have been cut off or a script may not have finished.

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
| `package.json` of a bundled package names another version, or is torn | stays | no trusted record: put back from the tarball. Trusted record: **removed and not put back** | removed and not put back in both | closed |
| The record names another integrity than the lock, same version | put anew whole | the published files are right; a file only the old one had stays | old bytes stay, the new record names the new integrity | closed |
| The record names no integrity, the lock does | put anew whole | as above | old bytes stay | closed |
| An update cut off between a file and its mode (0755) | not measured | `node_modules`: right at each of 39 cuts. A `file:` directory: **the mode is lost** at 2 of 75, and at 2 of 51 of a first install | lost in `node_modules` at 2 of 39 | closed in both |
| The undo after a failed install script cut off | not measured | the published files are right; a file of the newer version may stay | files of two versions, `package.json` names one | closed but for a file of the newer version at the top of the package (3 cuts; `main` 9) |
| A script adds to a neighbour and runs again | runs none | once: the neighbour is put anew first | added twice | closed by the narrowing |
| Same version, other bytes in the new lock, and the install failed or was cut off before | keeps the old bytes; in one probe, the record newer than the package, put anew | the published files are right | old bytes stay, the record names the new integrity | **open** |
| The package whose script edited a neighbour left the project, the record deleted | the edit stays | the neighbour is put anew | the edit stays | **open**, as npm |

- **Cuts at random** against a clean install, with failing scripts, about 28 s a run: the bytes of a version fixed and no
  script that edits a neighbour, 831 rounds on 8d712d8028 and 857 on `main`, no difference. Bytes of a version changing: 11
  kinds of wrong file on 8d712d8028, none on `main`, which leaves only extra files.
- **A marker of unfinished packages** (a file in `node_modules` from the first change to the end; what it names is put anew)
  does not close the open row: the same 11 kinds. It names what the cut install was changing; of the others only the
  record knew, and that is gone. Its price as tried: +42/-8 lines, `installer.ts` 811 of 800 lines, one write and one
  removal an install, 8 tests of `installer-shadow-*` red. One that keeps the whole former record was not tried.
- **In real Chromium**, replica storage: 155 cuts of a first install, 1,317,889 files read back, none partly written; 26 cuts of
  an update of 2,000 files, never two versions together. The per-file OPFS layout was not measured.

Probes, outputs and the marker patch are with the audit's evidence, `d01/` and `d01-a-review/`, not in the repository.

## Question

Worth another try, and by what: a record that outlives a cut install, so that what is on disk is known and not guessed? Or does the
declared limit stay?
