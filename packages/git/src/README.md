# `@riftydev/git` source

Belongs: what a git command decides, reads and writes in a repository, by git's rules, behind `makeGit` (`git.ts`, `types.ts`).
- isomorphic-git and its edges: `fs-adapter.ts`, `exact-read-failures.ts`, `http-plugin.ts`, `login-when-asked.ts`, `cors-proxy.ts`, `errors.ts`;
- names and settings: `config-text.ts` (the grammar), `repo-config.ts`, `refs.ts`, `ref-name.ts`, `pathspec.ts`, `ignore-rules.ts`, `shallow.ts`;
- index and worktree: `add.ts`, `status.ts`, `reset-index.ts`, `git-stash.ts`, `stash-log.ts`, `commit-refusal.ts`, `switch-ref.ts`, `switch-tree.ts` (moves the files for a checkout and a merge), `in-the-way.ts` (what stands where a new path goes), `worktree-entry.ts`;
- branches and history: `branch.ts`, `history.ts` (`git log`), `only-in.ts` (what one of two has), `left-behind.ts`;
- other repositories: `git-push.ts` (where a push goes);
- merge, each a user of the next: `merge.ts` (refusals, commit), `merge-base.ts`, `three-way.ts` (the files; writes nothing), `line-merge.ts`, `diff-lines.ts`, `shortest-edit.ts`. `line-diff.ts` is not of these: it prints `git diff`.

Not: arguments, exit codes and printed text (`packages/shell/src/commands/_git-*.ts`), file stores (`vfs`), egress (`net`).
Code close to git's own source does not come in: it is GPL/LGPL. Rules are written from what the program does.
