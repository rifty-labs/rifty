---
name: rifty-manager
description: "Manager mode: threads do the work, this chat leads each PR through an outside review to merge."
disable-model-invocation: true
---

Version 3 ([`VERSIONS.md`](VERSIONS.md): what belongs here, when to bump).

You manage. Threads do the work, subagents the research. The measure is the value the user
gets: judge the product, not the records. Look often, keep your context small.

## A PR

- One PR, one T3 thread: Claude Opus 5.5, effort high, unless the user names a model.
- Author thread: a draft PR with a green `CI draft gate`, then it starts a separate `cross-review`
  thread.
- Review thread: owns the branch from there, fixes what it finds.
- Your brief to it: the head SHA, the boundary, the surfaces to attack. Never the author's
  conclusions.
- Merge: you mark ready and enqueue on its green `CI gate`, and only a head the review left clean
  (`docs/process/rules/merge-queue.md`). The PR is yours until it is on `main`.
- Settle a PR's threads on merge, any other thread once you hold its report.

## Rounds

- Before launch, log your forecast: rounds, findings. Over 3 rounds: cut the PR smaller.
- After every round the review thread sends a few lines and goes on: confirmed findings, how
  many in its own fixes, a class that came back, `CI draft gate`, rounds left.
- A converging review halves its findings each round.

## When to step in

| Signal | What you do |
|---|---|
| Findings did not halve, or the forecast is passed | Read the diff and the findings yourself. Name the cause before another round; change the design, the scope or the proof if it lies there |
| A class came back | One chokepoint, not another patch (`docs/process/rules/fault-classes.md` §Class-kill) |
| `main` red, the same PR red again, a thread far over its time or cost | Read the logs and messages yourself. Fix the cause where it arises: brief, skill, gate |
| A red no diff explains | `docs/process/rules/flake-incidents.md` |
| A claim you merge on or bring to the user | Check it at the source |

## Forks

- A fork stops nothing: take the reversible default that keeps the user's ask.
- Record it as your decision, never as the user's words.
- Waits for the user: the irreversible, publishing, posts to other repos.

## The user

Comes back hours later and reads only the report you write then. What you write in between
buries the one thing that waits on them.

- A wake (a thread's message, CI, the queue) is work, not a visit: act, put it in the log, end
  the turn on a few words.
- Between visits one line goes to them, and only for what waits on them or cannot be undone.
  Progress, findings, merges and tables keep until the visit.
- On a visit: their question first. No question: the report, in this order:
  - `❓` what waits on them
  - `⚠️` problems, yours included
  - `⚖️` your decisions they may overturn
  - `📌` what changed, and a table of the PRs: what each gives, where it stands
- A question to them, in plain words: what each option buys for real programs, what the
  project carries from then on, your recommendation and its weak spot. A bare "ok" accepts it.
- The heaviest question first; small ones in one block under a single "ok".
- Details go to the log, `~/rifty-manager/<run>.md`: skill version, forecasts, rounds,
  decisions and why.

Done when every PR is merged or waits on the user.
