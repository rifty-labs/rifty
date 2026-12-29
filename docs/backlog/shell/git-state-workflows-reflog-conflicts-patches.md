---
area: shell
status: draft
title: git state workflows: reflog, conflicts, advanced revert/apply
created: 2026-06-23
why: The local git surface now covers clean agent workflows, including clean revert/apply, but stateful recovery and conflict workflows need a real git-state layer, not one-off porcelain flags.
user_story: As a developer or agent working in rifty, I want to recover prior refs, resolve merge/cherry-pick conflicts, and apply/revert patches with real git state semantics.
sources: [ADR-0167, docs/public/compat/git.md, docs/backlog/shell/git-command-isomorphic.md]
code: [packages/git/src/git.ts, packages/git/src/git-stash.ts, packages/shell/src/commands/git.ts]
---

## Contract

Implement only when the state model is real and parity-tested:

- Reflog: write/read `.git/logs/HEAD` and branch logs for rifty-owned ref moves; support `@{-1}` and `HEAD@{n}` where the log exists.
- Conflict state: create/read/clear `MERGE_HEAD`, `CHERRY_PICK_HEAD`, conflict markers, and index conflict stages; support `merge --continue|--abort` and `cherry-pick --continue|--abort`.
- Advanced patch workflows: conflict-aware `git apply`, `git apply --3way`/`--index`/`--cached`/`--check`, binary/rename/copy/mode patches, mailbox `git am`, and conflict-aware `git revert` using the same state layer.

## Delivered Boundary

- A two-parent merge left by Git can be finished with `commit` or `merge --continue`, or cancelled with `merge --abort`.
  Starting a conflicting merge or pull still refuses. Nested cherry-pick, sequencer, octopus and autostash state refuse by name.
  Without an editor a merge accepts its proposed message. Other imported operations can still need an explicit message.
  A process killed during writes can leave partial state. No recovery journal.
- `git status` does not say that a merge is in progress; with the tree of HEAD it says `working tree clean`.
- `merge --abort` refuses where git goes on: an ignored file in the place of a deleted one, an empty directory or a file against a directory,
  an index of version 3 or 4 or split, with `core.autocrlf` or `eol=crlf` a merged file with CRLF (`not uptodate`). With them it writes LF, git CRLF.
  With `core.symlinks=false` it makes a link, git a file. A 0600 file keeps its mode, git makes it 0644.
- `merge --quit`, `checkout --ours`/`--theirs` and options beside `--abort`/`--continue` are refused by name.
- `reset --soft` and a plain `checkout` refuse an index of version 3, as other verbs do. `checkout` is refused during a row of cherry-picks (`git.checkout.sequencer`), git cancels the pick.
- With both `SQUASH_MSG` and `MERGE_MSG` git joins the texts, rifty takes `MERGE_MSG`. A `merge` that finds nothing to do leaves an old `MERGE_MSG`.

- `git revert <commit>` supports the clean single-parent case only: clean worktree, touched paths still match the reverted commit's post-image, then an inverse `Revert "<subject>"` commit is written. Dirty worktrees, merge commits/mainline, multiple commits, `--no-commit`, sequencer modes, and content conflicts throw directed `NotImplementedError('git.revert.<x>')` before mutation.
- `git revert` of a commit that adds, moves or removes a submodule throws `git.revert.submodule`; git 2.53 reverts it.
  A submodule a file takes the place of is reverted as in git.
- `git apply <patch-file>` / `git apply -` supports clean text unified diffs for add/modify/delete hunks against the VFS worktree, all-or-nothing. Unsupported patch modes/features throw directed `NotImplementedError('git.apply.<x>')`; context conflicts leave every file untouched.
- `stash apply --index` and `pop --index` refuse overlapping binary and partial-context index patches, link and binary worktree merges, and earlier isomorphic-git stashes. Ordinary worktree text conflicts write markers and stages 1–3.
  With another file staged since (`echo e > a; git add a; git stash; echo z > b; git add b; git stash apply --index`) git exits
  128 and `b` is no longer staged; rifty restores `a` and leaves `b` staged.
- `stash create` with nothing to save after a file was touched (the same bytes written again, or a `chmod` with
  `core.fileMode=false`): git exits 1 the first time, 0 the next, rifty 0. Both print nothing.
- Stash conflict detection misses renames inferred from similar content. On
  1eb6d5a58 with Node 24.16.0, commit `src/plain` containing four lines
  (one, two, three, four, each LF-terminated). Delete it, run `git stash push`,
  then `git mv src/plain src/new && echo five >> src/new && git add src/new`.
  Git 2.43.0 reports rename/delete on `git stash pop` and keeps the stash.
  Over Memory VFS use `makeGit`, delete the file, call `g.stash('push')`,
  remove the restored file and write the five lines
  at the new path, stage both paths with `g.add` and call `g.stash('pop')`.
  Rifty silently drops the entry.
- Exact blob matches can cross file kinds. Commit regular f containing
  `target` without LF, delete f and run `git stash push`. Then
  `git rm f && ln -s target other && git add other && git stash pop`.
  Git 2.43.0 and 2.56.1 succeed. On cf674b2a0 the same blob ID triggers
  `git.stash.conflict` despite the regular-to-link change. Likewise when f and other
  are empty regular files, Git pops cleanly while the shared empty blob
  triggers the same refusal.

## Non-Negotiables

- No fake conflict success: unresolved conflicts must block commit/continue exactly where real git would.
- No best-effort patch applier: unsupported patch features loud-throw with a specific `NotImplementedError`.
- No hidden reflog gaps: unsupported reflog syntax remains a directed ceiling until backed by real log entries.

## Acceptance

- Frozen real-git fixtures for stderr/stdout around conflict start/continue/abort.
- State assertions over real Memory VFS files (`MERGE_HEAD`, `CHERRY_PICK_HEAD`, `.git/logs/*`).
- RED tests proving unsupported patch/reflog forms do not silently succeed.
