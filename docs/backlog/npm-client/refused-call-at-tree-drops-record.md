---
area: npm-client
status: draft
title: "With COI, some calls that leave `node_modules` as it is still drop the install record"
created: 2027-01-01
why: a refused rmdir or move of node_modules, or a no-op `npm install` of the original npm, changes nothing on Node; here the record goes, and the next open replaces the tree and the user's edits in it
user_story: As a developer whose tool tries `rmdir node_modules` or a move of it and gets an error, I want nothing changed, as on Node, but today my edits in `node_modules` are gone after the next open
sources:
  - docs/adr/playground/0261-root-bound-serialized-install-trust-claims-and-non-transferable-claim-ingress.md
  - docs/adr/playground/0307-install-trust-is-an-install-protocol-commit-not-tree-surveillance.md
  - tests/integration/install-record-guard-coverage.test.ts
code:
  - packages/workbench/src/workers/install-claim-guard.ts
  - packages/workbench/src/glue/package-mutation-executor.ts
  - packages/vfs/src/mutation-intent.ts
---

## Context

With COI the guard revokes before a call runs. Kept since 2027-01-02 (`treeOutcome`): only calls at a
`node_modules` itself whose outcome is known without applying them, by what is there when their turn in the
queue comes: `mkdir`, `mkdir -p`, `touch`/`utimes`, a `rename` onto one that holds entries. Everything else is as before.

**Calls at the project's directory revoke on purpose. Do not let them keep the record.** They guard the
installs that go past rifty's installer: npm 11.21.3 begins every one that changes the tree with `mkdir -p` of the
project (`npm ci` removes entries first), then moves packages aside one by one. Cut there, with the
record kept, the project opens over half a tree and is not repaired (measured 2027-01-02, by the version of this
change that kept it). The price: a no-op `npm install` of the original npm drops the record too, as before.

Left, by what `INSTALL_RECORD_SWEEP=full npx vitest run --project integration
tests/integration/install-record-guard-coverage.test.ts` prints (`lost:` lines: 1478 over 5240 `fs`
calls × four trees, 1773 before; 620 of them `copyFile` of a directory, EISDIR), in general:

- at `node_modules`: `rmdir` with packages in it (an `rm` intent has no `recursive`); a write, a file copied or a
  link made onto it (EISDIR, EEXIST); a directory copied onto it by one command (`cp -r other/node_modules .`);
- a move of it, or of a directory above it, that the fs refuses: onto a file or a link, into itself, to a directory
  that is not there or to another mount;
- at the project's directory or above: everything;
- at package.json: a call that leaves it as it is; the record stays, no longer trusted;
- a move among others in one `git mv`.

No answer and no record is worse than before (28 149 calls, `worse 0`), none trusts a replaced tree (`forged 0`).

### Declared: trusted where it was not before

Counted call by call in the same test (`DECLARED_CUTS`), as Node and ADR-0307 have it: what is written inside
`node_modules` does not change the trust.

1. A program that starts at `node_modules` (`mkdir -p node_modules`, then packages replaced) and is cut
   midway leaves a trusted record over half a tree; before, the next open repaired it. The first call is the one
   that must keep the record, so the two cannot be told apart. Not npm; yarn 1.22.22 and 4.19.0 remove the
   record themselves first (traced on Node).
2. npm cut in a nested project rifty installed in an earlier session: the queue does not know the project, so `mkdir -p`
   of it revokes nothing, before as now; the `mkdir -p node_modules` after it did. No open repairs a nested project;
   the next `npm install` there does, before as now.
3. pnpm 11.5.2, `pnpm install` with package.json as it was: the record stays over pnpm's tree, whole by then. The next
   open leaves it, and pnpm's and rifty's next install go on over it as on Node
   (`tests/browser-unit/pnpm-reopen.spec.ts`). With an edited package.json, or `pnpm add`, the next open puts rifty's tree in
   place of pnpm's, before as now. Both, step by step, before and now:
   `reference/refused-call-at-tree-drops-record/` (small packages, a stand-in for vite, no workspaces, no peers,
   one run a way).

## Next

`recursive` on the `rm` intent (`@riftydev/vfs` public type `VfsMutationIntent`; runtime-js fs handlers
and the shell fill it) answers `rmdir`. A change of a public type: the user decides. For a move, the source's side
of `rename` judged as its target is.
