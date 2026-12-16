# rifty-manager versions

For comparing runs. A version is a way of working; wording fixes keep the number.

`SKILL.md` holds how the manager manages. Repo mechanics (CI, queue, flakes) go to
`docs/process/`: in December six CI PRs wrote theirs into the skill and doubled it.

| Version | From | Commit | How the manager works | Known result |
|---|---|---|---|---|
| 1 | 2026-11-19 | 0ff488ca0 | In every review round: relays findings to the author, who fixes. | Over 2026-11-29..12-01 two managers woke 571 times, ~$322; longest review 11 rounds (#486). |
| 2 | 2026-12-06 | e2d061015 | By exception: the review thread fixes; the manager hears the start and the cap. | 21 rounds unnoticed (#534); four of six PRs of 2026-12-09 hit the cap. |
| 3 | 2026-12-16 | #805 | Sees every round as a short summary, relays nothing, looks when a PR leaves its forecast or the baseline. Details in a log file, summary in chat. | |

Baseline of version 3 (confirmed findings halve each round), from the six PRs of 2026-12-09:
#730 converged at 13, 3, 1. The other five did not halve by round 2: #733 13, 12, 12, 4, 3;
#729 11, 9, 7, 6, 4, 3; #726 11, 9, 6; #728 7, 4, 5, 2, 3; #732 11, about 6, up to 9, 7.
Fitted on these same PRs.
