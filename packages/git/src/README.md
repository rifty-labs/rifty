# `@riftydev/git` source

Belongs: what a git command decides, reads and writes in a repository, by git's rules, behind `makeGit` (`git.ts`, `types.ts`).
- isomorphic-git and its edges: `fs-adapter.ts`, `isomorphic-config.ts` (the settings it is shown), `exact-read-failures.ts`, `http-plugin.ts`, `login-when-asked.ts`, `cors-proxy.ts`, `errors.ts`;
- names and settings: `config-text.ts` (the grammar), `config-includes.ts` (the files `[include]` names), `repo-config.ts`, `refs.ts`, `ref-name.ts`, `pathspec.ts`, `ignore-rules.ts`, `attributes.ts` (`.gitattributes`), `shallow.ts`;
- index and worktree: `init.ts`, `add.ts`, `move-entry.ts`, `status.ts`, `reset-index.ts`, `git-stash.ts`, `stash-log.ts`, `commit-refusal.ts`, `switch-ref.ts`, `switch-tree.ts` (moves the files for a checkout, a merge and `reset --hard`), `in-the-way.ts` (what stands where a new path goes), `worktree-entry.ts`, `worktree-pairs.ts` (what files on disk change against the index or a commit), `line-ends.ts` (CRLF and LF between a file and its blob);
- branches and history: `branch.ts`, `create-tag.ts`, `commit-tree.ts` (the tree and the index of a commit), `changed-files.ts` (what differs between two), `staged-names.ts` (tree vs index and rename detection), `history.ts` (`git log`), `stored-commit.ts` (a commit as it is stored), `revision.ts` (what `v1~2` names), `short-ids.ts` (how short a name may be), `only-in.ts` (what one of two has), `left-behind.ts`;
- who and when: `ident.ts`, `date.ts`;
- other repositories: `clone.ts`, `fetch.ts`, `fetch-plan.ts` (what `fetch` and `pull` ask for), `haves.ts` (what they say is here), `fetch-store.ts` (what they write), `fetch-rules.ts` (which refs git moves there), `fetch-head.ts`, `one-branch.ts`, `whole-lists.ts` (refuses a list of refs that breaks off), `git-push.ts` (where a push goes), `push-refs.ts` (sends it);
- merge, each a user of the next: `merge.ts` (refusals, commit), `pull-settings.ts` (how a merge or a pull may end), `merge-base.ts`, `three-way.ts` (the files; writes nothing), `line-merge.ts`, `diff-lines.ts`, `shortest-edit.ts`. `line-diff.ts`, the hunks of `git diff`, uses the last two; `line-count.ts` counts its lines and tells a binary file.

Not: arguments, exit codes and printed text (`packages/shell/src/commands/_git-*.ts`), file stores (`vfs`), egress (`net`).
Code close to git's own source does not come in: it is GPL/LGPL. Rules are written from what the program does.
