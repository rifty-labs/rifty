---
area: npm-client
status: draft
title: "With COI, calls that leave `node_modules` as it is drop the install record, and the next open replaces the tree"
created: 2027-01-01
why: "`mkdir -p node_modules`, `touch` or a refused rename changes nothing of the tree, as on Node; here its record goes, and the next open puts a new tree in its place, the user's edits gone, healthy and without a word"
user_story: As a developer whose script starts with `mkdir -p node_modules`, I want my edits in `node_modules` to be there when I open the project again, as on Node, but today they are gone
sources: [docs/backlog/npm-client/reference/calls-that-leave-the-tree-drop-the-record/main.txt, docs/backlog/npm-client/reference/calls-that-leave-the-tree-drop-the-record/attempts.txt, docs/adr/playground/0261-root-bound-serialized-install-trust-claims-and-non-transferable-claim-ingress.md, docs/adr/playground/0307-install-trust-is-an-install-protocol-commit-not-tree-surveillance.md, PR #2342]
code: [packages/workbench/src/glue/package-mutation-executor.ts, packages/workbench/src/workers/install-claim-guard.ts, packages/workbench/src/workers/owner-vfs-authority.ts]
---

## Context

E80, S2. The record is `node_modules/.rifty-install-stamp.json`. With
COI the guard judges what a call asks for (`VfsMutationIntent`) before the call runs, and drops the record for any
at `node_modules` or above it. no-COI kept it at three refused renames and a
refused copy (`main` 9dfe8248, 2027-01-01, a scratch test).

`main` ca27583546, 2027-01-02; `<ref>` = `docs/backlog/npm-client/reference/calls-that-leave-the-tree-drop-the-record`,
output in `<ref>/main.txt`. Each line there says who made the call: `node`, a process of its own, or the terminal.

- `calls.spec.ts`: "calls after which Node has its tree: 34; of them the record is gone here: 20". By `node` at `node_modules`:
  `writeFileSync`, `mkdirSync`, `mkdirSync` recursive, `rmdirSync`, four `renameSync`, `copyFileSync`, `symlinkSync`, `utimesSync`; typed:
  `mkdir`, `mkdir -p`, `touch`, `echo >`. At the project's directory: `copyFileSync` and `utimesSync` by `node`, `mkdir`, `mkdir -p`
  and `touch` typed. The answer is Node's at `node_modules`.
- `open.spec.ts`: an edit in a package and a file of one's own in `node_modules`, then one call, then the project opened again.
  After `mkdir -p node_modules`, `touch node_modules`, `utimesSync`, a `renameSync` refused with ENOTEMPTY and a typed
  `mkdir -p /home/project` both are gone, health `healthy`. After `true` and after `mkdirSync('/home/project', { recursive:
  true })` by `node` both are there.

## The same call guards a cut npm

`npm-cut.spec.ts`: npm 11.21.3 of its own files, run by `node` in the open project, ended right after one of its calls, then an open.

| `npm install top@2.0.0` over `top@1.0.0`, ended after | the record | opened again |
|---|---|---|
| its `mkdir` of the project, the first call | trusted | `top 1`, the same tree |
| its `mkdir` of `node_modules`, the second | gone | `top 1`, a new tree |
| it moved `top` aside; it made the new directory | gone, `require` of `top`: MODULE_NOT_FOUND | `top 1`: repaired |
| it wrote package.json, either lock | pending | `top 2` |

So what drops the record for npm in the open project is `mkdir` of `node_modules`, the call this item is about: the
defect and the guard of a cut npm are one call; by what the call asks for they cannot be told apart. `npm install --no-save
top@2.0.0`, run to its end: the record gone, and the open puts `top 1` back.

A `npm install` with nothing to do keeps the record; it writes package-lock.json anew, and the next open replaces the tree all the
same.

## Tried, not merged

PR #2342, three attempts, three review rounds; each round found an input after which the record is trusted over a tree
rifty did not install and `main` drops it. The code: branch `t3/e80-attempt-kept-aside`; here `attempt-1.diff` to
`attempt-3.diff` over `main`, output in `<ref>/attempts.txt`.

| | `main` | 1 | 2 | 3 |
|---|---|---|---|---|
| what keeps the record | nothing | what the fs refuses or leaves, at the tree and at the project | the same, but for copies of a directory, moves from another mount, writes above a tree | `mkdir`, `utimes` and a refused `rename` at `node_modules` alone |
| of 34 calls after which Node has its tree, the record gone | 20 | 1 | 1 | 10 |
| npm ended after it moved `top` aside, opened again | repaired | MODULE_NOT_FOUND | MODULE_NOT_FOUND | MODULE_NOT_FOUND |

What the rounds found, each along an axis the one before had not looked at:

1. The kind of call. `cp -r` of another version over a nested project, then of the first: trusted over the other's tree. And
   answers: `renameSync` of a source that is not there EISDIR, Node ENOENT; `mv` of a `node_modules` from `/tmp` onto one
   holding only the record refused, `main` exit 0.
2. When it runs. `cp -r` of a tree from `/tmp` typed while the first install runs: trusted over the copied tree.
3. Several calls in one. `cp -rp <another tree>/. node_modules` asks for the copies and for the time of `node_modules` at once:
   trusted over the copied tree. Without `-p` `main` trusts it too. In the same round, the cut npm above.

Why it did not converge: the guard judges by what is asked for, and that does not say what else the command will do. Each
relief opened an input on a new axis.

Found in the third attempt and left there, by reading unless said: a `pnpm add` cut between its `mkdir` of `node_modules` and its
write of package.json kept the record (its calls traced on Node, replayed by the terminal's path); the forge probe of that branch tests the answer `ok` only for
writes at the record; its generated calls take the guard replaced in the test for `main`, go by the terminal's path alone and let
ENOENT and ENOTEMPTY pass; its table of declared answers takes both outcomes.

Judging by what changed in the tree instead of by what was asked for: not measured.

## Beside it

`rmdirSync(node_modules)` with packages in it: ENOTEMPTY, the record gone; an `rm` intent does not say whether it is recursive.
A rename of a directory that holds a copy of the record onto `node_modules`: EPERM, Node ENOTEMPTY; what is left there is
not pinned (`install-record-removal.test.ts`, `moved with its directory`).

Dedup: `guest-mkdir-node-modules-revokes-readiness.md` is about a `node_modules` that was not there;
`pnpm-tree-replaced-at-open.md` about what an open does after pnpm, by the same `mkdir`. Nothing on this in
`docs/process/traps.md` or `docs/adr/README.md` §Declined concepts (searched: install, record, stamp, tree, open).

## Next

Whether an open may replace a tree without a word is the question of `scripted-package-taken-away-without-a-host.md`, "The question
above it".
