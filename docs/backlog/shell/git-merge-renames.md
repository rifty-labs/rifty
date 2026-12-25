---
area: shell
status: draft
title: A merge does not see renamed files
created: 2026-12-24
why: "git follows a renamed file, rifty sees one gone and one new: `merge`, `cherry-pick` and `pull` end with 0 where git stops, or refuse where git merges"
sources: [host git 2.53.0 beside rifty and beside isomorphic-git's merge, review of #1464, docs/public/compat/git.md]
code: [packages/git/src/three-way.ts, packages/git/src/merge.ts]
---

## Context

As before #1464. In a base with `f`, `d/e` and more:

| Ours | Theirs | git 2.53.0 | rifty |
|---|---|---|---|
| `f` becomes `s` | `f` becomes `m` | 1, rename/rename | 0, both names |
| `f` becomes `s` | `f` deleted | 1, rename/delete | 0, `s` |
| `d` becomes `dd` | new `d/n` | 1, file location | 0, `d/n` |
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

`P`: the lines 1 to 5. That version also refused trees git merges: `a/b/c` and `a/b/d` moved apart beside a new `a/new`;
`a` moved into `b` beside `b` into `a`; 7,001 renames on one side.

With two best common ancestors rifty refuses what a rename could change (`git.<verb>.conflict`, `git.<verb>.criss-cross`),
and also a file deleted on both sides beside any new one, unless the same files are gone and new on both.

With any number of them it refuses a file that one side made a directory of the same name, or the other way round, and
the other side deleted: git merges unless it sees a rename.

isomorphic-git's merge could take several ancestors, or an older one, where git has one, and refused by that accident;
now such a merge is made, without its renames seen.
