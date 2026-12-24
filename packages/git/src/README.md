# `@riftydev/git` source

Belongs: a repository read and written as git does, over isomorphic-git and a `GitFs`:
- the facade (`git.ts`, `types.ts`, `errors.ts`) and what it stands on: the filesystem it is given (`fs-adapter.ts`), failed reads that stay failures (`exact-read-failures.ts`);
- one module an operation, whole: `commit-tree.ts`, `switch-*.ts`, `merge.ts`, `git-push.ts`, `add.ts`, `branch.ts`, the stash;
- readers of git's own texts, pure: configuration, refs and their names, dates, names of people, ignore rules, pathspecs, line counts and diffs;
- the way out: `http-plugin.ts`, `cors-proxy.ts`.

Not: options, output and exit codes of the command (`shell/src/commands/_git-*.ts`), the lock of a repository (`shell/src/repository-lock.ts`), the source control panel (`workbench`).
