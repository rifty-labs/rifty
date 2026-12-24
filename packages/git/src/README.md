# git — the repository behind `@riftydev/git`

`git.ts` = the `makeGit` facade over isomorphic-git; it only wires. Beside it, one file per operation
whose git behavior isomorphic-git lacks or differs in (`merge.ts`, `switch-tree.ts`, `push-refs.ts`,
`fetch-plan.ts`, …), and what they share: refs, config, ignore rules, the fs and http adapters, errors.

Belongs here: what a repository does, with typed results and errors. Doesn't: arguments, output text
and exit codes of the command (→ `packages/shell/src/commands/git.ts`, `_git-*.ts`), transport
(→ `@riftydev/net`), the VFS itself (→ `@riftydev/vfs`).
