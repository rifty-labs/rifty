---
area: shell
status: draft
title: git push sends all refs in one request and takes the options it refuses by name today
created: 2026-12-24
why: tools call `--force-with-lease`; an address rewritten by `insteadOf` gets the push instead of the one git writes to
sources: [packages/shell/tests/git-push.integration.test.ts, "PR #1466 review", git 2.53.0]
code: [packages/shell/src/commands/_git-push.ts, packages/git/src/git-push.ts, packages/git/src/push-refs.ts]
---

## Context

- Passed over: `url.<base>.insteadOf` and `pushInsteadOf` (git writes to the other address).
- Refused by name: `--follow-tags` and `push.followTags` (`npm version && git push --follow-tags` is a
  common release line), `--force-with-lease`, `--atomic`, `--all`, `--mirror`, `--prune`, `-o`, wildcard
  refspecs and `:`, `push.default=matching`, `remote.<name>.mirror`, a remote with several
  addresses (git writes to each).
- `origin/x` is written as `refs/remotes/origin/x` also where `remote.origin.fetch` places it elsewhere. A
  stale `origin/a` in the way of `origin/a/b`: the ref arrives, the command ends with 128, git's with 0.
  The same where the write of `refs/remotes/origin/x` fails: only the error is printed, not the ref that
  arrived, which git names first.
- isomorphic-git's `push` takes one ref, so three refs are three requests. `--atomic` needs one;
  a server hook that counts refs sees one at a time.
- `<id of a tag object>:t2` gets the advice for a commit. `@~1:refs/heads/b` matches nothing here.
- git 2.56 moves `refs/remotes/origin/main` after a push to the address of `origin` too; git 2.53 does not.
  rifty does as 2.53; the answer of 2.56 comes with the others (`shell/git-2-56-answers`).
