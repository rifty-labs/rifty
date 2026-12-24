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
- Refused by name: `--force-with-lease`, `--atomic`, `--all`, `--mirror`, `--prune`, `-o`, wildcard
  refspecs and `:`, `push.default=matching`, `remote.<name>.mirror`, a `remote.<name>.push` that covers
  the ref, a remote with several addresses (git writes to each).
- isomorphic-git's `push` takes one ref, so three refs are three requests. `--atomic` needs one;
  a server hook that counts refs sees one at a time.
