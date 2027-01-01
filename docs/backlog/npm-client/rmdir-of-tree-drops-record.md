---
area: npm-client
status: draft
title: "With COI, `rmdir` of a `node_modules` that holds packages drops the install record, where Node changes nothing"
created: 2027-01-01
why: the call fails (ENOTEMPTY) as on Node, but the record goes first; the next open replaces the tree and the user's edits in it
user_story: As a developer whose tool tries `rmdir node_modules` and gets ENOTEMPTY, I want nothing changed, as on Node, but today my edits in `node_modules` are gone after the next open
sources:
  - docs/adr/playground/0261-root-bound-serialized-install-trust-claims-and-non-transferable-claim-ingress.md
  - tests/browser-unit/fixtures/tree-calls.ts
code:
  - packages/workbench/src/workers/install-claim-guard.ts
  - packages/workbench/src/glue/package-mutation-executor.ts
  - packages/vfs/src/mutation-intent.ts
---

## Context

The one call left (2027-01-01). With COI a program's call at the tree directory revokes the record before it runs
only when it can remove or replace the directory (`directoryOutcome` in `install-claim-guard.ts`); a call the fs
refuses there, or one that leaves it as it is, keeps it. `fs.rmdirSync(node_modules)` and
`rmSync(node_modules)` reach the guard as the same intent, `{ kind: 'rm' }` with no `recursive`: the
guard cannot tell the `rmdir` that fails (ENOTEMPTY, Node changes nothing) from the recursive removal
that takes the tree, and revokes for both. no-COI keeps the record (`InstallClaimFs` revokes only a
recursive removal).

Rows: `rmdirSync · tree` in `tests/browser-unit/fixtures/tree-calls.ts` (`RECORD_NOT_ASSERTED`, COI): the
result is asserted as Node's, the record not. A node_modules holding only the record: `rmdir` passes and
revokes, as Node's empty directory goes (same fixture, `emptied: rmdirSync`).

## Next

`recursive` on the `rm` intent (`@riftydev/vfs` public type `VfsMutationIntent`; runtime-js fs handlers
and the shell fill it), then `directoryOutcome` answers ENOTEMPTY for a non-recursive removal of a
directory holding entries besides the record. A change of a public type: the user decides.
