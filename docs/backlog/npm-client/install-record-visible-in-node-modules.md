---
area: npm-client
status: draft
title: "A program that moves the entries of `node_modules` gets them all, as over npm's tree"
created: 2026-12-24
why: rifty keeps its install record in `node_modules/.rifty-install-stamp.json`; a program sees it, and gets EPERM when it renames it or copies a file onto its place
user_story: As a developer whose install moves every entry of a `node_modules` it made (`napi-postinstall`), I want them all moved as on Node, but today the record stays behind with EPERM and the tool prints "Failed to move"
sources:
  - docs/adr/distribution/0650-rifty-npm-first-the-original-npm-answers-the-rest.md
  - docs/adr/playground/0261-root-bound-serialized-install-trust-claims-and-non-transferable-claim-ingress.md
  - tests/browser-unit/npm-two-installers.spec.ts
  - docs/backlog/npm-client/reference/open-after-copy/keeps.txt
code:
  - packages/workbench/src/glue/install-stamp-authority.ts
  - packages/workbench/src/workers/install-claim-fs.ts
  - packages/workbench/src/workers/owner-vfs-authority.ts
  - packages/workbench/src/glue/package-mutation-executor.ts
---

## Context

`npm install unrs-resolver@1.13.0`: its `napi-postinstall` starts `npm install --prefix <temporary
directory>` and moves every entry of the `node_modules` made there. npm leaves
`node_modules/.package-lock.json`; rifty leaves its record. `rename` of it throws EPERM, as `copyFile` of it did
until 2027-01-01 (the guard keeps a program from writing a record), the tool prints "Failed to move" and goes on: the
binding is in place, `require('unrs-resolver')` works.

Removal is done (PR 1870, ADR-0261 correction 2026-12-28): `unlink`/`rm` of the record, or of a tree
holding it, revokes the claim and succeeds as on Node, both hosts (WASI `path_unlink_file`:
`backlog/runtime-wasi/wasi-unlink-of-install-record-unproven`); `npm ci` (npm 11.21.3's files) over
rifty's tree leaves Node's tree and output, no record (`tests/{browser-unit,no-coi}/npm-two-installers.spec.ts`).
Left:

- the record is seen (`readdir` of `node_modules`);
- rename *from* it → EPERM (transfer, ADR-0261), so moving every entry leaves it behind. Copy from it is
  done (ADR-0261 corrections 2027-01-01, 2027-01-02): a copy of `node_modules` or of a whole project, to any
  place, holds every entry; where the record's copy would land at a record's place (a place named
  `node_modules`, a project copied anywhere) it is left out, all else copied (`fs.cp*` ok, `cp -r` exit 0;
  `cp -r node_modules/. T`, T a link of that name to a directory of another name, copies it too).
  Left of it, the first three printed by `tests/{browser-unit,no-coi}/*project-copy.spec.ts` (124 cells against
  Node 24.16.0 and GNU coreutils 9.4, numbers in its first line; the forge probe beside them):
  - the copy lacks the record its source lists (`ls -a`);
  - a program's own walk by file (`copyFile`, streams) at a record's place stops there with EPERM, a
    partial copy left (cells `walk by file stops at the record`);
  - such a copy put back into a `node_modules` stops with EPERM at the record, now an ordinary file in
    the copy (forge `L rm node_modules, cp -r backup of project node_modules back`);
  - the copied project is not installed: at its next `npm install` its packages are written anew, a hand
    edit in them lost; an open leaves them as they are since 2027-01-02 (ADR-0635 Corrections) (`backlog/npm-client/hand-patch-without-trusted-record`, "the tree is
    copied in");
  - another installed project's `node_modules` copied over an installed project's own replaces its packages, as on Node.
    After `cp -r X/node_modules/. node_modules` the record stays trusted (ADR-0307); with COI `-p` ends that: it
    sets the time of `node_modules` itself, a change of the tree. Without COI the record stays with `-p` too (unit
    row; the opening not measured). Chromium, Workbench (COI), the project closed and opened after each copy. Two
    things looked at, a changed line and an added package: "copied" is both, "not copied" neither (`reference/open-after-copy/`, `main` ed02364895;
    the last column `reference/open-after-copy/keeps.txt`, each "after opening: line edited in the source: 1, package only the source had: 1", `healthy`, no registry request):

    | copy | by | main | now | opened again, now | opened again since 2027-01-02 |
    |---|---|---|---|---|---|
    | `cp -r X/node_modules/. node_modules` | terminal, `execSync` | exit 1, not copied, record there | exit 0, copied, record there | the copied packages | the copied packages |
    | the same | `spawn` | exit 1, copied, record there | exit 0, the same | the copied packages | the copied packages |
    | `cp -rp X/node_modules/. node_modules` | terminal, `execSync` | exit 1, not copied, record there | exit 0, copied, record gone | what was copied gone, record there | the copied packages, record gone |
    | the same | `spawn` | exit 1, copied, record gone | exit 0, the same | what was copied gone, record there | the copied packages, record gone |
    | `cp -r X/node_modules .` | terminal, `execSync` | exit 1, copied, record gone | exit 0, the same | what was copied gone, record there | the copied packages, record gone |
    | the same | `spawn` | exit 1, copied, record there | exit 0, the same | the copied packages | the copied packages |
    | `fs.cpSync`, `recursive` | a Node process | EPERM, neither of the two copied, record gone | ok, copied, record gone | what was copied gone, record there | the copied packages, record gone |
    | `fs.promises.cp`, `recursive` | a Node process | EPERM, neither of the two copied, record there | ok, copied, record there | the copied packages | the copied packages |

    Until 2027-01-02 an opening installed again there: health `healthy`, no issue; Run's lines were Vite's, none
    about the install. Since, it leaves the copy: Run is ready in all 12 ways of `keeps.txt`, the copied packages
    there after it;
- a removal resolved inside a contents scope (`git rm`) → EPERM;
- the page's removal of it (HostCommit: a delete the page commits into the VFS) → EPERM. Only a
  program's removal is a revocation: its FIFO slot rewrites the record in place, then that same
  removal takes it; a HostCommit carries no such removal (ADR-0261 correction's list).

A project without packages gets a `node_modules` with the record and `.package-lock.json`; npm 11.21.3
makes none.

Closed (2026-12-28, PR 1866): `chmod` of the record. Write, rename, a copy onto it and utimes stay EPERM.

### Hosts differ: a pending record removed mid-install

A program removes the record, or `node_modules` holding it, while rifty's own install of that root
is past its demote (pending record, epoch E), before its promote:

- no-COI: `InstallClaimFs.rmSync` removes the pending record (there the record is the claim; the
  authority's epoch stays E). The install's `promote` finds epoch E, no record, a `node_modules`
  there (whatever the install wrote after the removal): re-materialises the same pending E
  (`install-stamp-authority.ts` `promote`, written for project restore) and ends **trusted** — over
  a partial tree too, when the program removed `node_modules` (a package missing, Run skips the
  install).
- COI: the removal is a guarded mutation of the root; it waits for the install's FIFO slot, then
  revokes what it promoted: **untrusted** (`install-record-removal.fault.test.ts`
  `[concurrent-same-key]`).

The no-COI end trusts a tree a program changed after the install wrote it; removing `node_modules`
shows on Node's terms: a package is missing and Run does not install it. Fix: the no-COI removal ends
epoch E too, or promote's re-materialise tells a restore from a removal. Acceptance: both removals
(the record, `node_modules` recursively) mid-install, both hosts, end untrusted.

## Next

Moving: either the record lives outside the tree, or a program does not see it. The guard's reason
stays: a program must not be able to make a tree look installed. Acceptance: `readdir`, `rename` and
`cp` of `node_modules` by a program, compared with Node over npm's tree. Then the host divergence above.
