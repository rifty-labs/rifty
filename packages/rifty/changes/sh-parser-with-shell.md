### Changed

- A sandbox without cross-origin isolation loads 6.7 KB (gzip) less at its start: the parser of `sh` comes with the shell, on the first `sh`.
- What rifty lacks in a sh file a program starts (`umask`, `cmd &` …) is on that child's stderr, status 1. `spawn` threw `NotImplementedError`, and a run whose program did not catch it failed with that error.
