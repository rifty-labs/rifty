### Changed

- `git commit`, `status`, `checkout`, `restore` and `reset` take `app/[slug]/page.tsx` as the file of that name. Where the pattern fits another file too, these and `git add` and `git rm` refuse it before they write.
- `git add` and `git rm` name a pattern (`git add '*.ts'`) as what rifty lacks: `git.add.glob-pathspec`, `git.rm.glob-pathspec`. They said that no file matched.
- `git log`, `diff` and the verbs above see that `app/[post-id]` fits `app/t` too (to git the range `t-i` is `t`) and refuse it; they gave one of git's two files. So does `git diff --cached` beside a file whose deletion is staged.
