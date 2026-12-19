# Merge queue: from a reviewed head to `main`

Merge = enqueue (ADR-0588). The queue runs every lane on the PR's candidate and merges on that
run's green `CI gate`; one PR per candidate. It builds up to 3 candidates at once, each on the
one ahead of it: a candidate's tree is `main` + the PRs ahead + its own (branch
`gh-readonly-queue/main/pr-<N>-<the head it is built on>`), so a red names its PR only once
the candidates ahead of it landed.

## What runs where

- A draft's CI: static + build + node. Read it instead of rebuilding the head.
- Browser lanes: the queue's candidate, and a probe of a head on demand (§Browser probe).
  Locally: the spec files being edited.
- `CI gate` is read by state (`docs/process/traps.md` ci-draft-light-run,
  ci-cancelled-vs-timeout).
- The branch merges `main` only on a conflict (a red static stage on the merge with current
  `main` counts) or to bring a fix its red waits on.

## Browser probe

A whole browser lane on your head is CI's: 17 parallel jobs, ≈ 15–25 min, no local core.

```sh
gh workflow run ci.yml --ref <branch>
gh run list --workflow ci.yml --event workflow_dispatch --branch <branch> --limit 1
```

- Runs build + every browser lane on the branch head as pushed (not merged with `main`);
  static and node are the head's PR run's.
- Verdict: the job `CI probe gate`. The run has no `CI gate`: it neither admits to the queue
  nor blocks it, and flake-sentry files nothing from it.
- Required: a probe of the head you are about to mark ready, after the clean review; ready
  only after its verdict; none for a diff the PR run's `Change scope` reads `code=false`.
- More on demand: wherever you would replay a whole lane locally (before the review, after a
  fix). Not per push.
- A red job is read like a queue red (§Ejected): from the diff → fix, a review round, a
  probe of the new head; not from the diff → no hold. A new probe of a branch cancels its
  unfinished one; a push does not — `gh run cancel` the old head's.
- Budget: 180 jobs at once for the org (map Route); a probe holds 17. Past the cap jobs wait
  for a runner, none fails. Est. (map Open questions): 3 probes per candidate at today's
  volume peak ≤ 131; at 2× they delay ≤ 4% of jobs, ≈ 4 min at worst.

## Ready

After a clean review with no open red: push the deletion of the finished goal/item docs with
the referrer edits `pnpm docs:check` asks for (traps refs-check-docs-prefix), then mark the PR
ready, once. A push to a ready PR returns it to draft (traps ready-push-bounce).

## Enqueue

The head is the clean-reviewed one plus, at most, the deletion; any other new head gets a new
review. Its `CI gate` is green.

```sh
gh api graphql -f query='mutation($id:ID!,$sha:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$sha}){mergeQueueEntry{position}}}' \
  -f id="$(gh pr view <N> --json id -q .id)" -f sha=<reviewed head SHA>
```

This is the one route: `gh pr merge` and the T3 merge tool refuse here. Then
`watch_pull_request`: it wakes you when the PR merges or leaves the queue.

## Ejected

Find the candidate's run (`gh run list --event merge_group`, branch
`gh-readonly-queue/main/pr-<N>-…`), read its failed log yourself and route it by
[`flake-incidents.md`](flake-incidents.md) §A queue red:

- **From the diff**: `gh pr ready --undo <N>`, the run id to the review thread; the fix is a
  review round, then ready and enqueue as before.
- **Not the diff's**: enqueue again at once, same head.
- **No verdict** (the 6 h timeout or a cancel, no `CI gate` concluded): a red test job in the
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
