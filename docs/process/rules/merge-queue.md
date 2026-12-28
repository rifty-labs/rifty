# Merge queue: from a draft to `main`

Draft → review rounds → ready → enqueue → `main`. Merge = enqueue (ADR-0588).

## What runs where

- PR run, on every push: static + build + node. Its green `CI gate` admits to
  the queue.
- Browser probe, on your command: build + packed + every browser lane on the head (§Browser
  probe). Browser lanes locally: the spec files being edited.
- Queue candidate, on enqueue: static + build + node + packed on `main` + the PRs ahead + the
  PR; the browser lanes too unless a green probe of the PR's head stands for them — `Change
  scope`'s log and the `CI gate` line name the probe, or why none counts (none, red, re-run,
  cancelled, another head, API unreadable). Its branch:
  `gh-readonly-queue/main/pr-<N>-<the head it is built on>`. One PR per candidate, up to 3
  built at once, each on the one ahead of it: a red names its PR only once the candidates
  ahead of it landed. The queue merges on the candidate's green `CI gate`.
- `main`, after the merge: the browser lanes its candidate skipped. One run at a time; the
  newest waits and replaces an older waiting one, so one run may cover several merges. It is no
  one's gate: a red → `flake-incidents.md` §A red on `main`.
- Read the run instead of rebuilding the head. `CI gate` is read by state
  (`docs/process/traps.md` ci-draft-light-run, ci-cancelled-vs-timeout).
- The branch merges `main` only on a conflict (a red static stage on the merge with current
  `main` counts) or to bring a fix its red waits on.

## Browser probe

A whole browser lane on your head is CI's: 23 parallel jobs, ≈ 20–25 min, no local core.

```sh
gh workflow run ci.yml --ref <branch>
gh run list --workflow ci.yml --event workflow_dispatch --branch <branch> --limit 1
```

- Runs on the branch head as pushed (not merged with `main`); static and node are the
  head's PR run's.
- Verdict: the job `CI probe gate`. The run has no `CI gate`: it neither admits to the queue
  nor blocks it, and flake-sentry files nothing from it. Green, it saves the candidate its
  browser lanes; without it the candidate runs them (≈ 20 more jobs).
- Required: on the head you are about to mark ready (§Ready). None for a diff the PR run's
  `Change scope` reads `code=false`.
- On demand: where you would otherwise replay a whole lane locally — before the review,
  after a fix to what a browser lane reads. Not on every push.
- One verdict per head: a head with a `CI probe gate` verdict is not probed again, red
  included (a red stays red: a green second probe beside it, or a re-run one, does not count,
  the candidate runs the browser lanes). No verdict (the run was cancelled before `CI probe gate`
  concluded) → probe again, unless one of its jobs was already red: that is the head's red; a
  timed-out lane the gate reads red is a red (traps ci-cancelled-vs-timeout).
- A new probe of a branch cancels its unfinished one; a push does not — `gh run cancel` the
  old head's.

A red job is read like a queue red (§Ejected):

| Red | What you do |
|---|---|
| From the diff | Fix, a review round; the new head gets its own probe before ready |
| Not from the diff | No hold |

Budget: 180 jobs at once for the org (map Route); a probe holds 22. Past the cap jobs wait
for a runner, none fails. Est. at 17 a probe, 200 placements (map Open questions): 3 probes per candidate
— none past the cap at today's volume; at 2× up to 5.8% of jobs waited > 30 s, the longest
7 min. 6 per candidate: past the cap today in 36 of 200 (up to 2.1% of jobs waited > 30 s,
the longest 3 min).

## Ready

After a clean review with no open red, in this order:

1. Finished goal/item docs, if any: push their deletion with the referrer edits
   `pnpm docs:check` asks for (traps refs-check-docs-prefix).
2. Code diff: the head you will mark ready has a probe verdict (§Browser probe).
3. Mark the PR ready, once. A push to a ready PR returns it to draft (traps
   ready-push-bounce).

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
