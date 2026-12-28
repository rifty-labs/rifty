### Changed

- What rifty lacks in a sh file a program starts (`umask`, `cmd &` …) is told by that sh, as for `sh -c`: `sh: Not implemented: <feature> (<file>: line …)` on its stderr, status 1, nothing of the file run. `spawn`, `spawnSync`, `execFile` and the rest threw `NotImplementedError` instead of starting it.
