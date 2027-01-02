---
area: npm-client
status: draft
title: "With COI, calls that leave `node_modules` as it is drop the install record, and the next `npm install` puts every package anew"
created: 2027-01-01
why: "`mkdir -p node_modules`, `touch` or a refused rename changes nothing of the tree, as on Node; here its record goes, and the next bare `npm install` writes every package anew, the user's edits and files of their own in `node_modules` gone, where npm keeps both"
user_story: As a developer whose script starts with `mkdir -p node_modules`, I want my edits in `node_modules` to be there after the next `npm install`, as on Node, but today they are gone
sources: [docs/backlog/npm-client/reference/calls-that-leave-the-tree-drop-the-record/main.txt, docs/backlog/npm-client/reference/calls-that-leave-the-tree-drop-the-record/keeps.txt, docs/backlog/npm-client/reference/calls-that-leave-the-tree-drop-the-record/then-npm-install.spec.ts, docs/backlog/npm-client/reference/calls-that-leave-the-tree-drop-the-record/attempts.txt, docs/adr/playground/0261-root-bound-serialized-install-trust-claims-and-non-transferable-claim-ingress.md, docs/adr/playground/0307-install-trust-is-an-install-protocol-commit-not-tree-surveillance.md, PR #2342]
code: [packages/workbench/src/glue/package-mutation-executor.ts, packages/workbench/src/workers/install-claim-guard.ts, packages/workbench/src/workers/owner-vfs-authority.ts]
---

## Context

E80, S2. The record is `node_modules/.rifty-install-stamp.json`. With
COI the guard judges what a call asks for (`VfsMutationIntent`) before the call runs. no-COI kept it at three refused renames and a
refused copy (`main` 9dfe8248, 2027-01-01, a scratch test).

`main` ca27583546, 2027-01-02; `<ref>` = `docs/backlog/npm-client/reference/calls-that-leave-the-tree-drop-the-record`,
output in `<ref>/main.txt`.

- `calls.spec.ts`: "calls after which Node has its tree: 34; of them the record is gone here: 20". By `node` at `node_modules`:
  `writeFileSync`, `mkdirSync`, `mkdirSync` recursive, `rmdirSync`, four `renameSync`, `copyFileSync`, `symlinkSync`, `utimesSync`; typed:
  `mkdir`, `mkdir -p`, `touch`, `echo >`. At the project's directory: `copyFileSync` and `utimesSync` by `node`, `mkdir`, `mkdir -p`
  and `touch` typed. The answer is Node's at `node_modules`.
- `open.spec.ts`: an edit in a package and a file of one's own in `node_modules`, then one call, then the project opened again.
  On `main` before 2027-01-02: after `mkdir -p node_modules`, `touch node_modules`, `utimesSync`, a `renameSync` refused with ENOTEMPTY,
  `cpSync` of an empty directory and a typed `mkdir -p /home/project` both were gone, health `healthy`. Since the owner's decision of
  2027-01-02 (ADR-0635 Corrections) an open leaves a `node_modules` that stands as it is: `<ref>/keeps.txt`, "# open.spec.ts", all
  nine "opened: the edit there, mine.txt there", the record as the call left it, `healthy` (lane rows:
  `tests/browser-unit/open-keeps-existing-tree.spec.ts`).
- Where the loss is now, `<ref>/then-npm-install.spec.ts` (`keeps.txt`, "# then-npm-install.spec.ts"): the open keeps both, and the
  next bare `npm install` typed ends with "exit 0 \"npm: installed 12 package(s) …\"" and `"edit":false,"mine":false` wherever the
  record no longer vouches for the tree: `mkdir -p node_modules`, the record removed, a copy back, `package.json` changed,
  `package-lock.json` written again, the install cut off (7 of 7); with nothing done, `"edit":false,"mine":true` (D87). npm keeps
  both (`hand-patch-without-trusted-record.md`).

## The same call guards a cut npm

`npm-cut.spec.ts`: npm 11.21.3 of its own files, run by `node` in the open project, ended right after one of its calls, then an open.

| `npm install top@2.0.0` over `top@1.0.0`, ended after | the record | opened again, `main` before 2027-01-02 | opened again since (`keeps.txt`) |
|---|---|---|---|
| its `mkdir` of the project | trusted | `top 1`, the same tree | the same |
| its `mkdir` of `node_modules` | gone | `top 1`, a new tree | `top 1`, the same tree |
| it moved `top` aside; it made the new directory | gone, `require` of `top`: MODULE_NOT_FOUND | `top 1`; `.top-7HQIISUd` stays | as the cut left it: `top: MODULE_NOT_FOUND`, as on Node, until `npm install` (lane: `tests/browser-unit/npm-cut-kept-at-open.spec.ts`) |
| it wrote package.json, either lock | pending | `top 2` | `top 2`, record pending |

So what drops the record for npm in the open project is `mkdir` of `node_modules`, the call this item is about: the
defect and the guard of a cut npm are one call; by what the call asks for they cannot be told apart. `npm install --no-save
top@2.0.0`, run to its end: the record gone, and the open put `top 1` back; since 2027-01-02 it keeps `top 2`.

An install of the open itself that fails after its first write is the same: `degraded` at that open, and the next leaves what
was written and says nothing (on `main` before 2027-01-02 it installed again). Got only by a write made to fail in the unit
harness (`owner-package-restore-failure.fault.test.ts`'s, 2027-01-02); in Chromium a page closed at 45 moments of the
first open and 22 after it, and storage with room for 2, 6, 12 and 20 MB left the whole tree or none.

A `npm install` with nothing to do keeps the record; it writes package-lock.json anew, and the next open replaced the tree all the
same; since 2027-01-02 it keeps it.

## Tried, not merged

PR #2342, three attempts, three review rounds; each round found an input after which the record is trusted over a tree
rifty did not install and `main` drops it. The code: branch `t3/e80-attempt-kept-aside`; here `attempt-1.diff` to
`attempt-3.diff` over `main`, output in `<ref>/attempts.txt`.

| | `main` | attempt 1 | attempt 2 | attempt 3 |
|---|---|---|---|---|
| of 34 calls after which Node has its tree, the record gone | 20 | 1 | 1 | 10 |
| npm ended after it moved `top` aside, opened again | `top 1` | MODULE_NOT_FOUND | MODULE_NOT_FOUND | MODULE_NOT_FOUND |

What the rounds found, each along an axis the one before had not looked at. The `cp` and `mv` lines are of `finds.mts`, "Commands as typed in
the terminal (rifty's shell over the guard, no browser)":

1. The kind of call. `cp -r /tmp/v2/sub . ; rm -r /tmp/v1/sub/node_modules/pkg ; cp -r /tmp/v1/sub .`, `sub` a nested project: trusted over the
   other's tree. And answers: `renameSync` of a source that is not there EISDIR, Node ENOENT; `mv` of a `node_modules` from `/tmp` onto one
   holding only the record refused, `main` exit 0.
2. When it runs. `cp -r /tmp/v2/sub/node_modules .`, while the first install (a stand-in, held before its first write) runs: trusted over
   the copied tree.
3. Several calls in one. `cp -rp <another tree>/. node_modules` asks for the copies and for the time of `node_modules` at once:
   trusted over the copied tree. Without `-p` `main` trusts it too. In the same round, the cut npm above.

Why it did not converge: the guard judges by what is asked for, and that does not say what else the command will do.

Found in the third attempt and left there, by reading unless said: a `pnpm add` cut between its `mkdir` of `node_modules` and its
write of package.json kept the record (its calls traced on Node, replayed by the terminal's path); the forge probe of that branch tests the answer `ok` only for
writes at the record; its generated calls take the guard replaced in the test for `main` and go by the terminal's path alone; its table of
declared answers takes both outcomes.

Judging by what changed in the tree instead of by what was asked for: not measured.

## Beside it

`rmdirSync(node_modules)` with packages in it: ENOTEMPTY, the record gone; an `rm` intent does not say whether it is recursive.
A rename of a directory that holds a copy of the record onto `node_modules`: EPERM, Node ENOTEMPTY; what is left there is
not pinned (`install-record-removal.test.ts`, `moved with its directory`).

Dedup: `guest-mkdir-node-modules-revokes-readiness.md` is about a `node_modules` that was not there. Nothing on this in
`docs/process/traps.md` or `docs/adr/README.md` §Declined concepts (searched: install, record, stamp, tree, open).

## Next

The open's part was answered by the owner on 2027-01-02 (`scripted-package-taken-away-without-a-host.md`, "The question above it").
What is left: the record a call drops, and a typed `npm install` over a tree without a trusted record (a separate step).
