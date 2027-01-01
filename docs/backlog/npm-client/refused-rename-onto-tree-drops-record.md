---
area: npm-client
status: draft
title: "A refused rename or copy onto `node_modules` leaves the install record, as Node leaves the tree"
created: 2027-01-01
why: with COI a program's rename or copy onto `node_modules` that fails (EPERM, ENOTEMPTY) still removes the install record; the next open replaces the tree and the user's edits in it
user_story: As a developer whose tool renames a directory onto `node_modules` and gets ENOTEMPTY, I want nothing changed, as on Node, but today my edits in `node_modules` are gone after the next open
sources:
  - docs/adr/playground/0261-root-bound-serialized-install-trust-claims-and-non-transferable-claim-ingress.md
  - packages/workbench/src/workers/install-record-removal.test.ts
code:
  - packages/workbench/src/glue/package-mutation-executor.ts
  - packages/workbench/src/workers/owner-vfs-authority.ts
---

## Context

ADR-0261: "If an adapter cannot prove exclusion/removal-before-transfer, it rejects before mutation."
With COI (the program's call in the package guard's turn over `OwnerVfsAuthority`) a refused call whose
target is the tree directory itself changes it: the record goes, the claim with it. no-COI
(`InstallClaimFs`) keeps both. Measured 2027-01-01, main 9dfe8248 and its E08 head alike (a scratch test
over the `install-record-removal.test.ts` harness):

| call (target `/workspace/node_modules`, trusted record there) | COI: answer / after | no-COI: answer / after |
|---|---|---|
| `renameSync(dir holding a copy of the record)` | EPERM, record gone, untrusted | EPERM, record and claim kept |
| `renameSync(dir with a file)` | ENOTEMPTY, record gone, untrusted | ENOTEMPTY, kept |
| `renameSync(empty dir)` | ENOTEMPTY, record gone, untrusted | ENOTEMPTY, kept |
| `cpSync(dir holding a copy, recursive)` (owner plan) | EPERM, record gone, untrusted | EPERM, kept |
| rename/copyFile/writeFile at the record itself, rename of the record away | EPERM, kept | EPERM, kept |

The packages below stay in every row. Node 24.16.0: ENOTEMPTY, nothing changed (rename(2)).

Workbench, Chromium, persistence `required` (COI):
`echo "// USER EDIT" >> node_modules/picocolors/picocolors.js; echo mine > node_modules/mine.txt; mkdir emptydir`,
then `node -e "require('fs').renameSync('emptydir', 'node_modules')"` → `ENOTEMPTY: directory not empty,
rename 'emptydir' -> 'node_modules'`, `ls -a node_modules` no longer lists `.rifty-install-stamp.json`,
`workbench.health.snapshot()` `{"disposition":"healthy","issues":[]}`. Close and reopen the project: the
record is back, `picocolors.js` without the edit, `node_modules/mine.txt` gone, health still healthy: the
open replaced the tree (compat package-tooling, row over an existing `node_modules`).

Not pinned: `install-record-removal.test.ts` (`moved with its directory`, COI) asserts the refusal and that the
copy's bytes never land at the record, not what is left there.

A call that succeeds on Node and here loses the record the same way, `mkdirSync('node_modules', { recursive:
true })` over the tree, and so `fs.cpSync(dir, 'node_modules', { recursive: true })`, which starts with it:
`backlog/npm-client/guest-mkdir-node-modules-revokes-readiness` (one cause: a call at the tree itself is
classified `tree`).
