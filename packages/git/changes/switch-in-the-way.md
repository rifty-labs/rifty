### Changed

- What stands in the way of a file a switch of branches writes or removes is found by code rewritten from observed behaviour and checked against recorded answers of live git.

### Fixed

- A switch refused for a changed file in a directory that becomes a file no longer names the caller's directory as well: git gives one reason.
- An empty `.git` directory in a directory that becomes a file no longer refuses the switch, as in git.
- With `submodule.recurse`, a switch that puts a file in the place of a submodule with files, or of a directory over it, is refused by name (exit 128): it deleted changes in the submodule, where git refuses.
