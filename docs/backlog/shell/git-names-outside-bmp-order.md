---
area: shell
status: draft
title: git cannot read a tree with an emoji name beside a full-width one
created: 2026-12-24
why: "`git add` and `git commit` of `🌻` and `Ｚ` in one directory write a tree and an index in an order git refuses"
sources: [host git 2.53.0 fsck of a repository rifty wrote, isomorphic-git 1.38.5 compareStrings]
code: [packages/git/src/merge.ts, packages/shell/tests/_git-pair.ts]
---

## Context

Found in the review of #1464, on main before it; no merge is needed. In `packages/shell/tests`, with
`pair()`: write `🌻` (U+1F33B) and `Ｚ` (U+FF3A), `git add -A`, `git commit -m x`, then `reread('ls-tree', 'HEAD')`:

```
error in tree f7819d9e…: treeNotSorted: not properly sorted
fatal: unordered stage entries in index
```

git sorts names by their UTF-8 bytes. isomorphic-git's `compareStrings` (trees and index) compares
UTF-16 units: a character past U+FFFF sorts before U+E000..U+FFFF. Only such a pair in one directory
(for the index: in one repository) is hit.

## Question

Whether the order is put right in isomorphic-git (upstream or a patch) or the writers refuse such a pair by name.
