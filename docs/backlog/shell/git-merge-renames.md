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

Single merge base, Git 2.53.0. A file renamed on one side and deleted or renamed otherwise on the other, and a new file
in a directory the other side moved, used to commit without a warning. Now `git.<verb>.rename-conflict` stops them before
the merge writes. The check knows moves of whole files and what they say of directories. In 23,000 random pairs of branches it refused none of the 10,080 merges that git makes and a merge path
by path gets right.

What it cannot see merges path by path with 0, where git stops:

| Base | Ours | Theirs | git 2.53.0 | In the commit |
|---|---|---|---|---|
| `a` | `a` becomes `m`, a line changed | `a` deleted | rename/delete | `m` |
| `a` | `a` becomes `m`, a line changed | `a` becomes `n`, a line changed | rename/rename | `m` and `n` |
| `x/1` `x/2` | `x` becomes `y`, both files changed | new `x/new` | file location | `y/1` `y/2` `x/new` |
| `x/1` `y/3` | `x/1` becomes `y/1` | new `x/new`, `y/3` deleted | file location | `x/new` `y/1` |
| `p/LICENSE` `q/LICENSE`, equal | `p` becomes `r`, `q` deleted | `p/LICENSE` deleted | rename/delete | `r/LICENSE` |

The first three need contents compared. In the fourth `y` is gone on the other side: had it moved, git would leave
`x/new`, and rifty cannot always tell. In the last git pairs equal files in the order it finds them, partly that of a hash
table (`handle_deferred_entries` in `merge-ort.c`); rifty stops only if no pairing of them suits both sides. A first
version compared contents and took any pair for possible: in branches that share changes it refused 212 of 1,570 merges
git makes, over one licence in several packages, and still missed conflicts.

Missed, of the conflicts of renames that merge path by path (3,000 to 5,000 pairs each):

| Random branches | Missed |
|---|---|
| packages with one licence and one-line `index.js` | 68 of 688 |
| the same, both branches with some changes in common | 202 of 1,138 |
| other files, changes in common | 41 of 224 |
| all files much alike, changes in common | 216 of 741 |
| whole files and directories moved | 28 of 1,679 |
| directories that often change places | 49 of 2,080 |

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
