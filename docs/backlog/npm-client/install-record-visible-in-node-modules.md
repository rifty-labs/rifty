---
area: npm-client
status: draft
title: "A program that moves the entries of `node_modules` gets them all, as over npm's tree"
created: 2026-12-24
why: rifty keeps its install record in `node_modules/.rifty-install-stamp.json`; a program sees it, and gets EPERM when it renames it or copies anything onto its place
user_story: As a developer whose install moves every entry of a `node_modules` it made (`napi-postinstall`), I want them all moved as on Node, but today the record stays behind with EPERM and the tool prints "Failed to move"
sources:
  - docs/adr/distribution/0650-rifty-npm-first-the-original-npm-answers-the-rest.md
  - docs/adr/playground/0261-root-bound-serialized-install-trust-claims-and-non-transferable-claim-ingress.md
  - tests/browser-unit/npm-two-installers.spec.ts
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
  done (E08, ADR-0261 correction 2027-01-01): `fs.cpSync`/`fs.cp`/`fs.promises.cp`/`cp -r` of
  `node_modules` and `copyFileSync` of the record to a non-record path give Node's tree, the record an
  ordinary file (`tests/browser-unit/workbench-copy-node-modules.spec.ts`). To any place named
  `node_modules` (`cp -r node_modules backup/` too):
  EPERM at the record, `fs.cp*` leaves `.bin` (4 links) copied before it, `cp -r` all but the record,
  exit 1; Node 24.16.0 and GNU cp copy all (same spec, declared). A copy of an
  installed project's directory, into a new directory or another project, meets the same refusal, its
  `node_modules` going with it: `fs.cp*` EPERM with what sorts before the record copied (no package, no
  `package.json`, no `src`), `cp -r` exit 1 with all but the record; main and E08 alike in all 24 cells
  (two hosts, three targets, four ways), Node 24.16.0 and GNU cp 9.4 copy all. Counts as printed:
  `reference/project-copy-stops-at-record/output.txt`, by `probe.spec.ts` beside it;
- without COI, a `node_modules` holding only the record is not empty: `rename` of an empty directory onto
  it and `rmdir` of it answer ENOTEMPTY, where Node (and COI, which revokes the record first) replace it
  (`tests/browser-unit/fixtures/tree-calls.ts`, `emptied: …`, declared);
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
