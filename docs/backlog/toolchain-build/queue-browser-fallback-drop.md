---
area: toolchain-build
status: draft
title: Drop the queue candidate's browser fallback once no open PR holds a pre-2026-12-28 CI gate
created: 2026-12-28
why: a candidate still looks up a green browser run of its PR head and runs the browser lanes without one — needed only for heads whose `CI gate` went green before the ready mark ran every lane; after them it is dead machinery
epic: ci-throughput-5x
sources: [ADR-0588]
code: [tools/checks/ci-change-scope.mjs, tools/checks/ci-gate.mjs, .github/workflows/ci.yml]
---

## Context

ADR-0588 correction 2026-12-28b. The fallback: `headProof`, `candidateProof`, `candidateHead`
(`ci-change-scope.mjs`), the gate's `merge_group` branch on `browser_proof`.

What still reaches it, each a green `CI gate` with no browser lane behind it:

- a head last run before the correction landed (open drafts included: the old green stays on the SHA);
- a stacked PR whose base branch carries the old `ci.yml`, retargeted to `main` later;
- not of the old rules: a PR whose diff was documentation-only against its stacked base, retargeted
  to `main` over a base that never landed — `edited` runs nothing.

Check: for every open PR, the head's latest green `CI gate` run has its browser jobs green or a
documentation-only `Change scope`.

## A ready run on the old base (audit G12, measured 2027-01-01 on `93c2a836ff`)

The fallback itself rests on a run of another tree. `headProof` (`ci-change-scope.mjs:154-159`)
takes a `pull_request` run by `head_sha`, workflow path and event; the run's base is not read.
`ci.yml:11` has no `edited`: a retarget runs nothing and the head's green `CI gate` stays (#1887,
#1878, #1885 were enqueued with no PR run after their retarget; before #1943, when the ready mark ran
nothing either). A stacked PR green on its ready mark against base B, retargeted to `main` with no
push: its candidate skips the browser lanes on that run. The lanes saw head ⊕ B, the candidate is head ⊕ `main`; a change in B that is in
neither is gone from the landed tree, and a break only a browser lane sees reds `main`'s push run
(`docs/process/rules/flake-incidents.md` §A red on `main`). A red probe on the head newer than that
run changes nothing: the green `pull_request` run still wins.
`node docs/backlog/toolchain-build/reference/queue-browser-fallback-drop/head-proof.mjs` →
`reference/queue-browser-fallback-drop/head-proof-93c2a836.txt`.

Same class ADR-0588 accepts (correction 2026-12-28: «Accepted: a break only a browser lane sees,
between two PRs green apart, reaches `main` … The probe tests the head, not its merge with
`main`.»): on a `main`-based PR a revert landed after its ready run removes a change the same way.
The difference: here the removed change is B's, landed by no PR in the queue.

Cases of the condition: 0 in three days and 15 PRs, not in a month. It can arise only since #1943
landed (2026-12-28T22:51Z): before it `headProof` did not exist, a candidate rested on a probe at
most, and no PR run had browser lanes since the queue (#588, 2026-12-06). Of the PRs merged since, 15 were
retargeted onto `main`, 7 with a candidate of their own, each after a PR run that followed the
retarget; 2 of the other 8 (#1936, #2020) had no such run, and the run before it had its browser lanes
skipped.

How often PRs are retargeted, all of December 2026 (the condition does not apply before #1943; `node
docs/backlog/toolchain-build/reference/queue-browser-fallback-drop/recount.mjs 2026-12` →
`reference/queue-browser-fallback-drop/recount-2026-12.txt`): 875 PRs merged, 91 with a base change,
89 retargeted onto `main` (25 by GitHub, its old base merged and deleted); 21 with no PR run at the
merged head after the retarget — 19 over an old base landed by the retarget, 2 (#1897, #1907) whose
old base landed after it and before the candidate was created (`git merge-base --is-ancestor`), both
candidates resting on a probe. The usual order is a retarget, then the ready mark (12 of the 15 since
#1943, 1 s to 5 h later): a new full run against `main`. Open stacked PRs on 2027-01-01: 12 (`gh pr
list --state open --limit 300 --json baseRefName --jq '[.[]|select(.baseRefName!="main")]|length'`).

No single source for a run's base: `github.event.pull_request.base.sha` exists in the run and in its
logs only (`BASE_SHA:` in `Change scope` and `lint-and-typecheck`, the checkout's `Merge … into …`),
and logs expire after 90 days (job 110063643898 of 2026-09-30: HTTP 410); the run object carries
`head_sha`, and its `pull_requests` is empty once the PR merged (run 52301557474) — live, not a record
of the run.

## Question

The third case outlives the transition: what refuses it once the fallback is gone (a run on the base
change, or classifying a PR against `main` whatever its base)?

And a green run on another base (above) — what refuses it, at what cost? Measured so far:

- the ready run records its base SHA (e.g. an artifact) and `headProof` requires it to be an
  ancestor of the candidate's base: passes an old base that landed by merge, with no force-push after
  the run (#1940's run base `e107d1df1e` is in `main`); a new record and API read in the gate;
- `headProof` reads the PR's timeline for a base change after the run: needs the PR number from the
  head (reading it off the queue's branch name is rejected, ADR-0588 correction 2026-12-28); refuses
  a sound run too, over an old base that has landed (the shape of all 21 above): without a green
  probe that candidate runs the browser lanes;
- `edited` (base change) in `ci.yml`: a lanes-by-event change of ADR-0588. Closes it only if that
  run runs every lane (a full run per retarget of a ready PR); with a draft's lanes the old `CI gate`
  stays green and `headProof` takes the pre-retarget run.
