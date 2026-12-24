### Fixed

- `git add` and `git commit -a` that add many files do not read and write the index for each one: 1000 files took 3-8 s, now about 0.5 s.
