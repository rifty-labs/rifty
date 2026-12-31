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

Single merge base, Git 2.53.0. A file moved on one side and deleted or moved elsewhere on the other used to commit without
a warning. Now `git.<verb>.rename-conflict` stops it before the merge writes. The check knows moves of whole files only.
In 20,000 random pairs of branches it refused none of the 8,674 merges that git makes and a merge path by path gets right.

What it cannot see merges path by path with 0, where git stops:

| Base | Ours | Theirs | git 2.53.0 | In the commit |
|---|---|---|---|---|
| `x/1` | `x` becomes `y` | new `x/new` | file location | `x/new` `y/1` |
| `x/1` `x/2` | `x/1` becomes `y/1`, `x/2` `z/2` | new `x/new` | directory rename split | `x/new` `y/1` `z/2` |
| `a` | `a` becomes `m`, a line changed | `a` deleted | rename/delete | `m` |
| `a` | `a` becomes `m`, a line changed | `a` becomes `n`, a line changed | rename/rename | `m` and `n` |
| `p/LICENSE` `q/LICENSE`, equal | `p` becomes `r`, `q` deleted | `p/LICENSE` deleted | rename/delete | `r/LICENSE` |
| `l` | `l` becomes `t` | `l` becomes `t`, new `c` equal to it | rename/rename | `c` `t` |

Directories: a version of the check foretold the first two from the files that moved whole. Each review found another rule of
`merge-ort.c` by which git leaves the directories alone (a swap of two, one inside another, a name already taken), and there
it refused merges git makes. Renamed and changed files need contents compared. Equal files git pairs in the order it finds
them, partly that of a hash table (`handle_deferred_entries`); rifty stops only if no pairing of them suits both sides. A
version that compared contents and took any pair for possible refused 212 of 1,570 merges git makes, over one licence in
several packages whose branches share changes.

Missed, of the conflicts of renames that merge path by path (3,000 to 4,000 pairs each):

| Random branches | Missed | Of them directories alone (`file location`, `directory rename split`, `implicit dir rename`) |
|---|---|---|
| packages with one licence and one-line `index.js` | 237 of 570 | 175 |
| the same, both branches with some changes in common | 293 of 943 | 107 |
| other files, changes in common | 128 of 252 | 71 |
| all files much alike, changes in common | 270 of 696 | 82 |
| whole files and directories moved | 234 of 1,691 | 230 |
| directories that often change places | 236 of 1,587 | 230 |

The other way round, git moves a file after its directory and so settles what rifty refuses. Base `a/b/x` `a/k` `a/m`; both
move `a/b/x` to `a/x`; ours moves `a/m` to `a/b/m`, theirs to `d/m`. Git takes ours back to `a/m`, prints `CONFLICT (file
location)`, exits 0 and commits `d/m`. With `merge.directoryRenames=true` also: base `a/f` `c/k`, ours `b/f` `b/k`, theirs
`c/f` `c/k`; git commits `b/f` alone. Before the check rifty committed both names in either. 5 of 27,500 pairs, with `true`
109 of 13,500. A declared difference, pinned in `git-merge-renames.integration.test.ts`. Parity needs files moved after
their directory, all of git's rules of directories with it.

In a base with `f`, `d/e` and more:

| Ours | Theirs | git 2.53.0 | rifty |
|---|---|---|---|
| `f` becomes `s` | `f` becomes `m` | 1, rename/rename | 128, refused |
| `f` becomes `s` | `f` deleted | 1, rename/delete | 128, refused |
| `d` becomes `dd` | new `d/n` | 1, file location | 0, `d/n` stays |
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
