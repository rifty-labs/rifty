---
area: shell
status: draft
title: isomorphic-git write-side failure swallows (mkdir/write with no prior read failure)
created: 2026-08-15
why: ADR-0357 kills read-failure→absence lies; write-side swallows inside isomorphic-git remain
sources: [PR #260 class-kill sweep of node_modules/isomorphic-git 1.38.x, PR #1856 review]
code: [packages/git/src/exact-read-failures.ts]
---

## Context

ADR-0357's carrier latches non-absence READ failures and fail-stops subsequent
writes. Sweep found write-side swallows it does not reach when no read failed
first: `FileSystem.mkdir` returned success on codes other than EEXIST/ENOENT
(fixed upstream, isomorphic-git 1.45.16 throws them); checkout
`updateIndex` paths log-and-continue on some failures (console.warn at
isomorphic-git updateIndex). FACADE-authored write swallows sit on the same
axis (`packages/git/src/git.ts`): `ensureParentDirs` mkdir `.catch(() =>
undefined)`, restore/reset unlink `.catch(() => undefined)`, clone-cleanup
`removeTree(...).catch(() => undefined)` — a genuine write failure there
(EDQUOT/EIO with no prior read failure) vanishes; the inventory must include
them. Axis: quota-perm-fail → torn-state at the same VFS→isomorphic-git
boundary, write direction (the read direction — including the clone
gitdir-existence probe — has ADR-0357 coverage, with the reset exception below). Reachable: OPFS quota
exhaustion mid-checkout/clone. Same axis, attribution direction: a write
ISSUED inside an abandoned parallel branch (Promise.all sibling of a failed
read) that reaches the fs AFTER its operation window settled is refused:
each operation has its own fs (ADR-0357, 2026-12-24); in-flight writes are
already beyond the gate. Needs its own fault inventory (which write
verbs can lie to which facade ops) before a mechanism — likely the same
carrier latching write rejections that isomorphic-git converts into
"success".

## Reset removal (PR #854, 2026-12-17)

The facade also swallows a **read** failure inside an index mutation.
On fe4c5439d, Node 24.16.0, Memory VFS via `makeGit`: commit `a`, stage
`extra`, inject EIO once at the second `lstat('/r/.git/index')` during
`reset({ mode: 'mixed', target: 'HEAD' })`. Reset resolved and `listFiles()`
returned `['a', 'extra']`. Shell `git reset --mixed HEAD` calls this path.
`resetIndexTo` catches every `git.remove` rejection. ADR-0357 covers
`readFile` and `readdir`, not this index probe. Include it in the shell Git
fault inventory above (quota-perm-fail → provenance-lie).

## A damaged object is taken for a written one (PR #1856 review, 2026-12-28)

An object file that is there is not written again, whatever is in it. On f041270875, Memory VFS,
fixed author and committer dates: `git commit -m two`, `git reset --soft HEAD~1`, empty the file of
that commit object, `git commit -m two` again.

- git 2.53.0: 128, `object file … is empty`, `cannot update ref`; HEAD and index stay, `status` works.
- rifty: 0, the ref moves; then `git log` and `git status` end with 128, `Invalid compressed buffer`.

With no hooks too. Not measured: a blob or a tree, whose name does not depend on the time, so a
write cut short is met again by the next `git add` of the same content (corrupt-input → torn-state).
