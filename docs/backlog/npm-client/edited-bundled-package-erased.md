---
area: npm-client
status: draft
title: "`npm install` removes a bundled package whose `package.json` changed on disk, and does not put it back"
created: 2027-01-01
why: exit 0 and no word, the next `npm install` does not put the package back, `npm ci` does; the program finds another version above it, or nothing
user_story: As a developer whose dependency bundles a package that I or an install script changed, I want the next `npm install` to leave it as npm does, but today its directory is emptied without a word
sources: [docs/backlog/npm-client/reference/edited-bundled-package/erased.mts, docs/backlog/npm-client/reference/edited-bundled-package/forms.mts, docs/backlog/npm-client/reference/edited-bundled-package/attempts.mts, docs/public/compat/package-tooling.md, "PR #2325"]
code: [packages/npm-client/src/installed-tree-cleanup.ts, packages/npm-client/src/installer.ts]
---

## Context

Audit D18, S4: a declared limit (compat "`npm install` over an existing `node_modules`"). Here rifty **trusts** its record of the
tree; without a trusted one it is `hand-patch-without-trusted-record`, another cause.

`inner` is bundled in `holder`, `holder` does not change. On disk the `package.json` of `inner` names another version or another
package, is torn or is gone, or a file stands in the place of `inner`. The next `npm install`, with a name or without, or
`npm uninstall <name>` empties the directory, its code too: exit 0, `inner` named in no line but those of `npm warn` on install scripts. Only `npm ci` in the probe
brings it back. npm 11.21.3 leaves what is there. A field more in the same `package.json`, or edited code, removes nothing.

The same **with nothing changed on disk** where that `package.json` is torn in the tarball itself: gone with the second install,
back with `npm ci`, gone again with the next install (`erased.main.txt`, `nothing changed`; after `npm ci`: `forms.main.txt`, `says leaf`, `manifest torn`, `none`). In 11 tarballs, of the
6 packages of the survey below that bundle any and of 5 known ones, none of 1328 bundled manifests is (`D18/survey/tarballs.out`).

Cause: `removeReplacedPackages` counts what is in the tarball of every package of the tree as coming, and clears what does not
have the name and version the tarball's `package.json` has; one that cannot be read matches nothing, itself neither; `installer.ts` does not write `holder` again, since the record says it is finished.

Each command and each outcome, coi and no-coi, `main` 821a0b47a4, Node v24.16.0, npm 11.21.3, a local registry:
`reference/edited-bundled-package/erased.main.txt`, printed by `erased.mts` beside it.

## Ways to it

- **By hand**: an edit of that `package.json`.
- **An install script** that changes `version` there (`name` was changed by hand only). Whose script does not matter: of the package around it, of the
  bundled package itself, of a neighbour (same probe, a synthetic package). Nobody touches anything, and the second
  `npm install` empties the directory.
- **Seen in live packages: none.** Of the 2476 packages of the audit's survey 6 bundle any, 3 of them have an install script (printed by
  `manifests.mjs` and `tarballs.mjs` of its evidence, `D18/survey/`, not in the repository). Read, with those of the packages they bundle: `snyk@1.1310.0`, `@oracle/suitecloud-cli@4.1.1`, `@salesforce/cli@2.162.7`; 0 of 3
  change a bundled `package.json`.
- **Not looked at**: packages outside the survey, the scripts of projects. `patch-package@8.0.1` leaves out `^package\.json$` by
  default when it makes a patch (`dist/index.js:68`); whether that covers a nested package was not run.

## Three tries, none merged

PR #2325, closed: each head was worse than `main` in a shape the tables of its round did not have. The heads, the variants and the
probes: branch `t3/d18-attempt-kept-aside`, efdceea6f0.

| Head | What it did | Where it was worse than `main` |
|---|---|---|
| dbda8060ff | passes over each directory that is in the tarball of a finished package; a file or a link in its place still goes | a package placed on its own over a copy in that tarball gets its new version written over the old one's files; and a copy the owner does not name in `bundleDependencies` stays in forms where `main` ends as npm |
| eaf1ae9125 | nothing in the tarball of a finished package counts as coming | a needed package there that `bundleDependencies` does not name, though it names another, so the lock has it without `inBundle`, goes with the second install; nothing was changed on disk. In a `file:` directory the unnamed copy stays in some forms (below) |
| 846d9e2413 | passes over what is in the tarball of a finished package and is `inBundle` in the lock, whatever stands there: a file or a link too | a package placed on its own over a copy in that tarball is `inBundle` in the lock too when the project bundles one above it. With the user's link in its place the install writes through it, **over the user's source, exit 0**; with a file or a link to nothing it fails; a file more stays |

`attempts.mts` runs the three shapes, `attempts.main.txt` is `main`: what the next try has to keep. Each head differs from it in
its own shape; dbda8060ff leaves the file more of the third too.

A fourth, 846d9e2413 but not for a package placed on its own, is **not measured** beyond the third shape.

`forms.mts` generates what decides it: what the owner says it bundles, whether it needs the copy, what is on top, whether the
`package.json` in the tarball is whole, an edit, a `file:` directory, another version, the owner anew, the project bundling the
owner. `forms.main.txt` is `main`. Run on the heads, against `main` at each step (outputs: the evidence, `D18/record-review/heads/`):

- dbda8060ff: `leaf to another version` with `says nothing` and `leaf` needed has a file more than npm; the unnamed copy stays in
  most forms of `says inner` and `says nothing` with `edited` or `manifest torn`.
- eaf1ae9125: `says inner`, `leaf` needed, `manifest whole` misses files with `none`, and with `edited` also after `npm ci` and after
  `the owner anew`; the unnamed copy stays in `file: directory` with `manifest torn`, and with `says nothing`, `edited`.
- 846d9e2413: worse in no form. The table is not complete: the third shape is not in it.

The sums in its last line count more than this limit: forms with nothing edited are unlike npm too, such as `says nothing`, `leaf`
needed, `leaf@2` on top, where npm keeps the copy in the tarball and rifty puts the registry's in its place.

## Question

Worth a fourth try, when no live package is known to need it? If so, first the list of all that decides whether the cleanup
touches a directory inside an installed package, and who writes it afterwards.
