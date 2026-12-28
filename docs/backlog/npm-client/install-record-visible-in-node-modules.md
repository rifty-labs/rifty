---
area: npm-client
status: draft
title: "A program that moves or removes the entries of `node_modules` gets them all, as over npm's tree"
created: 2026-12-24
why: rifty keeps its install record in `node_modules/.rifty-install-stamp.json`; a program sees it, and gets EPERM when it renames, copies or unlinks it
user_story: As a developer who runs `npm ci` (npm 11.21.3's files) over the tree rifty's npm installed, I want a fresh tree as on Node, but today it fails with EPERM and leaves only the record in `node_modules`, a state in which the next Run skips the install
sources:
  - docs/adr/distribution/0650-rifty-npm-first-the-original-npm-answers-the-rest.md
  - docs/adr/playground/0261-root-bound-serialized-install-trust-claims-and-non-transferable-claim-ingress.md
  - /home/user/rifty-npm-pnpm-research/stamp-removal-2026-12-28/ (probe specs, dumps, README)
  - tests/browser-unit/npm-two-installers.spec.ts (green rows; the `npm ci` step is the one line to add)
code:
  - packages/workbench/src/glue/install-stamp.ts
  - packages/workbench/src/workers/install-claim-fs.ts
  - packages/workbench/src/workers/owner-vfs-authority.ts
  - packages/workbench/src/glue/package-mutation-executor.ts
---

## Context

`npm install unrs-resolver@1.13.0`: its `napi-postinstall` starts `npm install --prefix <temporary
directory>` and moves every entry of the `node_modules` made there. npm leaves
`node_modules/.package-lock.json`; rifty leaves its record. `rename` and `copyFile` of it throw EPERM
(the guard keeps a program from writing a record), the tool prints "Failed to move" and goes on: the
binding is in place, `require('unrs-resolver')` works.

### Removal (2026-12-28, COI Workbench; `npm ci` also no-COI SDK; oracle Node 24.16.0 + npm 11.21.3)

After rifty's `npm install` (5 packages with commands, fixture `tests/browser-unit/fixtures/npm-two-installers.ts`):

- As on Node (exit 0, `node_modules` gone with the record): `fs.rmSync('node_modules', {recursive, force})`,
  `fs.promises.rm`, callback `fs.rm`, `renameSync('node_modules', 'gone')` + rm, `npm run clean`
  (`rm -rf node_modules`), typed `rm -rf node_modules`.
- Red, all of them unlink the record itself; Node: exit 0, empty:
  - (a) readdir + `unlinkSync` + `rmdirSync` walk (rimraf's posix strategy, also the runtime's fs
    `rimraf` in `fs-entry-ops.ts`): exit 1, `EPERM: operation not permitted, unlink
    'node_modules/.rifty-install-stamp.json'`, 24 entries left;
  - (b) removing the contents, keeping the directory, as `npm ci` does
    (`for (n of readdirSync('node_modules')) rmSync('node_modules/' + n, {recursive, force})`): without
    try it stops at the record; with try (as npm) only the record is left;
  - (c) `npm ci` itself, both hosts: exit 255, `npm error code EPERM … unlink
    '<here>/node_modules/.rifty-install-stamp.json'` with a stack of rifty internals, `node_modules`
    holds only the record. Node: exit 0, `added 5 packages`.
- False "installed": the state `npm ci` leaves, reached by (b) (all but the record), `openProject` again
  (`persistence: 'required'`, `installOnRun`, vite 7.3.6, lock `bu-vite-7.3.6-dev`): Run skips the
  install, `vite: command not found`, exit 127; `ls -a node_modules` → `.  ..  .rifty-install-stamp.json`.
  An explicit rifty `npm install` there reinstalls. ADR-0307 keeps trust when a program deletes
  *packages*; the lie comes only from the record itself staying.

Why unlink is EPERM, ADR-0261 §Non-transferable reserved metadata: "Only the install-stamp authority
may directly create, overwrite, copy to, rename to/from, or change it. External exact-path mutations
fail before apply with a deterministic `EPERM`-class error"; "Ancestor deletion/reset remains
supported: the authority durably revokes affected claims before real mutation. Direct access to the
reserved file is not a Node-parity surface; real Node does not create this Rifty metadata." Unlink
is refused as an exact-path mutation; no mechanism the ADR names is about deletion: all are
transfer/forgery (`lossy-aggregate`, replay, `poisoned-cache`, torn transfer). Decision (manager,
2026-12-28): this is a bug, not a declared ceiling; "not a Node-parity surface" is not a reason, a
program that removes entries one by one is an ordinary program. The fix amends ADR-0261's clause.

Revocation today has three paths: COI, classification in `package-mutation-executor.ts` →
`install-stamp-authority` revoke; no-COI, `install-claim-fs.ts` `revokeIn` (recursive `rmSync`,
`renameSync`); install scripts, `scriptsOfInstall` → `execution.revokeClaims`. EPERM is thrown in two
places: `OwnerVfsAuthority.rmSync` (`assertWrites`, `firstInSubtree` → `reservedInstallClaimError`) and
`InstallClaimFs.rmSync` (`guardedPath`).

A project without packages gets a `node_modules` with the record and `.package-lock.json`; npm 11.21.3
makes none.

Closed (2026-12-28, PR 1866): `chmod` of the record, so `chmod -R u+w .` works after an install. It
changes no byte of the record and keeps the install trusted. Write, rename, copy, remove and utimes stay EPERM.

## Next

Removal first (owner: the PR-2 thread of 2026-12-28; decided above, with an ADR-0261 amendment):
unlinking the record = revoke, through the existing path, then the unlink. Red rows first, both hosts, Node's outcome over npm's tree: `unlinkSync`
/ unlink callback / `promises.unlink` / `rmSync` of the file / rm callback / `promises.rm` / rimraf walk
(a) / contents as ci (b) / `npm ci` (c) / `rm -r node_modules` / `rm -r` of the project / rename of
`node_modules` / rename of the record (stays EPERM: transfer) / typed `rm` of the record / typed
`rm -rf node_modules/*` / WASI `path_unlink_file`; plus the reopen + Run row above. The `npm ci` step
of `tests/{browser-unit,no-coi}/npm-two-installers.spec.ts` is one line in `SCENARIOS`.

Then moving: either the record lives outside the tree, or a program does not see it. The guard's
reason stays: a program must not be able to make a tree look installed. Acceptance: `readdir`,
`rename` and `cp` of `node_modules` by a program, compared with Node over npm's tree.
