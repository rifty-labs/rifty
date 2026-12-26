### Fixed

- `diff` of a long file takes memory by its length, not by lines × lines: with a `package-lock.json` of 30,000 lines 115 MB and 0.05 s, before 7.6 GB and 6.7 s.
- `diff` shows the hunks of `git diff --no-indent-heuristic`: a block that could stand in several places is where git leaves it, and a long file changed in many places has git's changes, not the fewest.
