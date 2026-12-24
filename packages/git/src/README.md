# `@riftydev/git` source

Belongs: what a git command decides, reads and writes in a repository, by git's rules, behind `makeGit` (`git.ts`, `types.ts`).
- isomorphic-git and its edges: `fs-adapter.ts`, `exact-read-failures.ts`, `http-plugin.ts`, `cors-proxy.ts`, `errors.ts`;
- names and settings: `config-text.ts` (the grammar), `repo-config.ts`, `refs.ts`, `ref-name.ts`, `pathspec.ts`, `ignore-rules.ts`;
- index and worktree: `init.ts`, `add.ts`, `move-entry.ts`, `status.ts`, `git-stash.ts`, `commit-refusal.ts`, `switch-ref.ts`, `switch-tree.ts` (moves the files for a checkout and a merge), `worktree-entry.ts`;
- branches and history: `branch.ts`, `create-tag.ts`, `commit-tree.ts` (the tree and the index of a commit), `left-behind.ts`, `merge.ts`. `line-diff.ts` prints `git diff`, `line-count.ts` counts lines and tells a binary file;
- who and when: `ident.ts`, `date.ts`;
- other repositories: `fetch.ts`, `fetch-plan.ts` (what `fetch` and `pull` ask for), `haves.ts` (what they say is here), `fetch-store.ts` (what they write), `fetch-head.ts`, `one-branch.ts`, `whole-lists.ts` (refuses a list of refs that breaks off), `git-push.ts` (where a push goes), `push-refs.ts` (sends it).

Not: arguments, exit codes and printed text (`packages/shell/src/commands/_git-*.ts`), file stores (`vfs`), egress (`net`).
Code close to git's own source does not come in: it is GPL/LGPL. Rules are written from what the program does.
