# rifty-manager versions

For comparing runs. A version is a way of working; wording fixes keep the number.

| Version | From | Commit | How the manager works | Known result |
|---|---|---|---|---|
| 1 | 2026-11-19 | 0ff488ca0 | In every review round: relays findings to the author, who fixes. | Over 2026-11-29..12-01 two managers woke 571 times, ~$322; longest review 11 rounds (#486). |
| 2 | 2026-12-06 | e2d061015 | By exception: the review thread fixes; the manager hears the start and the cap. | 21 rounds unnoticed (#534); four of six PRs of 2026-12-09 hit the cap. |
| 3 | 2026-12-16 | #805 | Sees every round as a short summary, relays nothing, looks when a PR leaves its forecast or the baseline. Details in a log file, summary in chat. | |
