---
area: shell
status: draft
title: A merge cannot follow renamed files
created: 2026-12-24
why: "Git merges an edit into a renamed file. Rifty refuses the merge, cherry-pick or pull."
sources: [host git 2.53.0 beside rifty and beside isomorphic-git's merge, review of #1464, docs/public/compat/git.md]
code: [packages/git/src/three-way.ts, packages/git/src/merge.ts]
---

## Context

Single merge base, Git 2.53.0 and 2.56.1. The first three rows used to commit without a warning.
Now `git.<verb>.rename-conflict` stops them before the merge writes. The check uses diff similarity
without resolving competing matches. It can also refuse a clean merge. For example, start with identical
`a` and `b`. Leave only `m` on one branch and `b` and `m` on the other, all identical. Git merges them.

It refuses a swap too: `a/1` becomes `b/1` on one side, `b/2` becomes `a/2` on the other. Git leaves both and warns.

Above 100,000 candidate pairs, both sides together, rifty refuses (`git.<verb>.rename-limit`). Git 2.53.0 compares up to `merge.renameLimit`
squared on each side, 49,000,000 by default, then merges without the comparison and warns. So 10 files deleted on both sides
beside 10,001 unrelated new ones merge in git and are refused here. `merge.renameLimit` and
`diff.renameLimit` are not read: with a small one git merges, both names in the commit, what rifty refuses.

In a base with `f`, `d/e` and more:

| Ours | Theirs | git 2.53.0 | rifty |
|---|---|---|---|
| `f` becomes `s` | `f` becomes `m` | 1, rename/rename | 128, refused |
| `f` becomes `s` | `f` deleted | 1, rename/delete | 128, refused |
| `d` becomes `dd` | new `d/n` | 1, file location | 128, refused |
| `f` becomes `s` | `f` changed | 0, the change is in `s` | 128, refused |
| `f` becomes `s` | the same, `s` executable | 0, `s` executable | 128, refused; before #1464 0 with our mode |

Which files git pairs is a matter of its rules. A first version, taken out of #1464, followed some of them. These
trees merged with 0 where git stops:

| What decides | Base | Ours | Theirs |
|---|---|---|---|
| order among equal files | `a/f` `z`, equal | `other`, the same | `a/f` |
| a name is unique before unneeded files are left out | `a/f` = `P y`, `z/f` | `b/f` = `P x`, `better` = `P y` and a blank line | `b/f` as ours, `z/f` |
| where the rest of the directory went | `a/f` = `P y`, `a/key` | `b/f` = `P x`, `b/key`, `c/f` = `P y` and a blank line | `c/f` as ours, `a/key` |
| four candidates for a name, one with nothing alike among them | `a/a` `b` `c` `d` `e`, the last four `P y` | `q` = `P x` | `a/a`, `a/new`, `q` as ours |
| 100 equal files are looked at | `a0` to `a99` and `z`, equal | `x/z`, the same | all but `a0` |

`P`: the lines 1 to 5. That version also refused trees git merges: `a` moved into `b` beside `b` into `a`; 7,001 renames on one side.

With two best common ancestors rifty refuses what a rename could change (`git.<verb>.conflict`, `git.<verb>.criss-cross`),
and also a file deleted on both sides beside any new one, unless the same files are gone and new on both.

With any number of them it refuses a file that one side made a directory of the same name, or the other way round, and
the other side deleted: git merges unless it sees a rename.
