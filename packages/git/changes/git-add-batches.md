### Changed

- `add` takes a list of paths too. It writes the index once per 100 files or 1 MB. Before, it did so for each file: 1000 files took 3 s.
- `add` of a path that is neither on the disk nor in the index fails before anything of the call is written.
