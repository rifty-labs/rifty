# Merge queue: from a draft to `main`

Draft → review rounds → ready → enqueue → `main`. Merge = enqueue (ADR-0588).

## What runs where

- Draft, on every push: static + build + node. Verdict `CI draft gate`; it admits nothing.
- Ready mark: every lane on the head (31 jobs, ≈ 25–30 min). Its green `CI gate` is the required
  check: GitHub refuses to enqueue the PR without it. Browser lanes locally: the spec files
  being edited.
- Queue candidate, on enqueue: static + build + node + packed on `main` + the PRs ahead + the
  PR. Its branch: `gh-readonly-queue/main/pr-<N>-<the head it is built on>`. One PR per
  candidate, up to 3 built at once, each on the one ahead of it: a red names its PR only once the
  candidates ahead of it landed. The queue merges on the candidate's green `CI gate`. (A head
  whose `CI gate` predates the ready-mark rule: the candidate runs the browser lanes too,
  `backlog/toolchain-build/queue-browser-fallback-drop`.)
- `main`, after the merge: the browser lanes its candidate skipped. One run at a time; the
  newest waits and replaces an older waiting one, so one run may cover several merges. It is no
  one's gate: a red → `flake-incidents.md` §A red on `main`.
- Read the run instead of rebuilding the head. `CI gate` is read by state
  (`docs/process/traps.md` ci-draft-light-run, ci-cancelled-vs-timeout).
- The branch merges `main` only on a conflict (a red static stage on the merge with current
  `main` counts) or to bring a fix its red waits on.

## Ready

After a clean review with no open red, in this order:

1. Finished goal/item docs, if any: push their deletion with the referrer edits
   `pnpm docs:check` asks for (traps refs-check-docs-prefix).
2. No red on the head: the mark is no way past one (`flake-incidents.md`). An unfinished draft
   run needs no wait: the full run replaces it.
3. Mark the PR ready, once: it starts the full run. A push returns the PR to draft and cancels that
   run (traps ready-push-bounce).
4. Wait for `CI gate`. From the diff → `gh pr ready --undo <N>`, fix, a review round, ready again.
   Not from the diff → `flake-incidents.md` §Your PR's run is red. Marking the same head ready
   again after a red is a re-roll; after a run cancelled without one it is the way to a verdict.

Optional, for a draft: `gh workflow run ci.yml --ref <branch>` runs build + packed + the browser
lanes on its head where you would otherwise replay a whole lane locally (verdict `CI probe gate`,
22 jobs of the org's 180). Not before the ready mark: that run repeats every lane.

## Enqueue

The head is the clean-reviewed one plus, at most, the deletion; any other new head gets a new
review. Its `CI gate` is green (none yet, or red → GitHub refuses). Retargeted to `main` after its
ready mark, with no push since, it carries the old base's browser verdict and the candidate skips the
browser lanes on it (`backlog/toolchain-build/queue-browser-fallback-drop`). What tests it without
the old base: a probe, on the head alone (read its `CI probe gate` yourself: a red one does not stop
the candidate), or a push and its new ready mark, on the head merged with `main`.

```sh
gh api graphql -f query='mutation($id:ID!,$sha:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$sha}){mergeQueueEntry{position}}}' \
  -f id="$(gh pr view <N> --json id -q .id)" -f sha=<reviewed head SHA>
```

A PR of a GitHub stack is refused there (`This pull request is part of a stack and must be enqueued using
the asynchronous merge REST API`). The stack's lower PR first, each by:

```sh
gh api -X PUT repos/<owner>/<repo>/pulls/<N>/merge-async -f sha=<reviewed head SHA> -f merge_action=merge_queue
```

`sha` is its `expectedHeadOid`: a moved head cancels the merge. It answers `status: pending` and a `uuid`, and the PR
shows in the queue. The base of such a PR cannot be changed (`Cannot change the base branch because the pull request
is part of a stack`): the upper one moves to `main` by itself once the lower has merged, and still goes by `merge-async`.

These are the routes: `gh pr merge` and the T3 merge tool refuse here. Then
`watch_pull_request`: it wakes you when the PR merges or leaves the queue.

## Ejected

Find the candidate's run (`gh run list --event merge_group`, branch
`gh-readonly-queue/main/pr-<N>-…`), read its failed log yourself and route it by
[`flake-incidents.md`](flake-incidents.md) §A queue red:

- **From the diff**: `gh pr ready --undo <N>`, the run id to the review thread; the fix is a
  review round, then ready and enqueue as before.
- **Not the diff's**: enqueue again at once, same head (a browser test stably red on `main`:
  `flake-incidents.md` §A red on `main`).
- **No verdict** (the 90 min timeout or a cancel, no `CI gate` concluded): a red test job in the
  run → the cases above; none → enqueue again and tell the user, runners are short.

A red or cancelled candidate is an ejection only when the PR left the queue — read it, not
the run (`null` = out):

```sh
gh api graphql -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){mergeQueueEntry{state position}}}}' \
  -f o=<owner> -f r=<repo> -F n=<N>
```

A candidate built on one that did not land (its branch names a head `main` never reached)
is rebuilt by the queue: still queued → nothing to do, the new candidate is the verdict
(`ci:report`: rebuilt); out → the cases above, its red read against the tree it ran on (the
PRs ahead included).

`pnpm ci:report` counts candidates by outcome. More ejections by reds not from the diff, or
more runs with no verdict, are the manager's to investigate.
