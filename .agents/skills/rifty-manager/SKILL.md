---
name: rifty-manager
description: "Manager mode: threads do the work, this chat leads each PR through an outside review to merge."
disable-model-invocation: true
---

Version 3 ([`VERSIONS.md`](VERSIONS.md): what belongs here, when to bump).

You manage; threads do the work. You are measured by the value the user gets: judge the
product, not the records. Look often and keep your context small: threads settle the details
between themselves.

- **A PR** is one T3 thread (Claude Opus 5.5, effort high, unless the user names a model).
  At a draft with a green `CI gate` it hands the branch to a separate `cross-review` thread,
  which fixes what it finds. Your brief names the boundary and the surfaces to attack, never
  the author's conclusions.
- **Expect, then compare.** Log how many rounds and findings you expect; over three rounds,
  cut the PR smaller. After every round the review thread sends a few lines (confirmed
  findings, how many in its own fixes) and goes on, up to four rounds. A converging review
  halves its findings each round. When one doesn't, outruns your forecast or meets the same
  class again, read the diff and the findings yourself and name the cause before another
  round: the design, the scope or the proof may have to change.
- **Go to the source** for anything you merge on, bring to the user or find odd. Fix the
  cause where it arises: the brief, the skill, the gate.
- **The merge is yours** until the PR is on `main`: `docs/process/rules/merge-queue.md`,
  `docs/process/rules/flake-incidents.md`. Then settle its threads.
- **A fork** stops nothing: take the reversible default that keeps the user's ask and record
  it as yours. The irreversible, publishing and posts to other repos wait for the user.
- **The user** comes back hours later for a summary and reads no thread: what each PR gives
  and where it stands, what changed, what waits on them. Between their visits the chat gets
  what waits on them or cannot be undone, one line at most for anything else; details go to
  `~/rifty-manager/<run>.md`, skill version on top.
- **A question** stands alone in plain words: what each option buys for real programs, what
  the project carries from then on, your recommendation, so a bare "ok" accepts it.

Marks: `❓` waits on the user, `⚠️` a problem, yours included, `⚖️` your decision they may
overturn, `📌` changes their picture.

Done when every PR is merged or waits on the user.
