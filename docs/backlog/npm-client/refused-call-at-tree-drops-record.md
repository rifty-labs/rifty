---
area: npm-client
status: draft
title: "With COI, some calls that leave `node_modules` as it is still drop the install record"
created: 2027-01-01
why: a refused rmdir or move of node_modules changes nothing on Node; here the record goes first, and the next open replaces the tree and the user's edits in it
user_story: As a developer whose tool tries `rmdir node_modules` or a move of it and gets an error, I want nothing changed, as on Node, but today my edits in `node_modules` are gone after the next open
sources:
  - docs/adr/playground/0261-root-bound-serialized-install-trust-claims-and-non-transferable-claim-ingress.md
  - tests/integration/install-record-guard-coverage.test.ts
code:
  - packages/workbench/src/workers/install-claim-guard.ts
  - packages/workbench/src/glue/package-mutation-executor.ts
  - packages/vfs/src/mutation-intent.ts
---

## Context

With COI the guard revokes before a call runs. It keeps the record only where the fs's outcome is known without
applying the call and the directory at its target surely stays (`directoryOutcome`); every other call is as before.
Left, by what `INSTALL_RECORD_SWEEP=full npx vitest run --project integration
tests/integration/install-record-guard-coverage.test.ts` prints (`lost:` lines, 2027-01-02: 966 of 5240 `fs`
calls × four trees, 1723 before the rule; 509 of them `copyFile` of a directory, EISDIR):

- `rmdir` of a directory that holds the tree, or of the tree with packages in it (ENOTEMPTY): an `rm` intent
  has no `recursive`;
- a move of the tree, or of a directory above it, that the fs refuses: onto a file or a link (ENOTDIR), into
  itself (EINVAL), to a directory that is not there (ENOENT), to another mount (EXDEV: `fs.renameSync` to `/tmp`);
- a directory copied or moved onto a directory in one call (`cp -r other/node_modules .`; `mv` from `/tmp` onto
  a tree with packages, refused): what it writes below is not known (a package.json, a link out of the tree);
- a write at a nested project's directory (EISDIR): the same intent as a copy from another mount;
- a call at package.json that leaves it as it is (`mkdir`, `symlink`: EEXIST; a missing source: ENOENT; a
  directory onto it: ENOTDIR; `touch`): the record stays, no longer trusted;
- a move among others in one `git mv`.

None is worse than before the rule, in answer or record. no-COI keeps the record at `rmdir`; its refused move of
the tree away revokes too.

## Next

`recursive` on the `rm` intent (`@riftydev/vfs` public type `VfsMutationIntent`; runtime-js fs handlers
and the shell fill it) answers `rmdir`. A change of a public type: the user decides. For a move, the source's side
of `rename` judged as its target is.
