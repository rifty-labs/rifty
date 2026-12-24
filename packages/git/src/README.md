# git/src — git on the VFS

`git.ts` = the facade (`makeGit`): one method per thing a caller asks; the rest serves it. A module
holds one rule of git (which paths a pathspec takes, which commit a revision names, what a checkout
may overwrite) over isomorphic-git's objects and refs, and answers with data or a typed error (`errors.ts`).

Belongs here: what git does to a repository. Doesn't: options, usage texts, output and exit codes
(→ `packages/shell/src/commands/_git-*.ts`), the filesystem itself (→ `@riftydev/vfs`), HTTP
beyond the smart-HTTP plugin (→ `@riftydev/net`).
