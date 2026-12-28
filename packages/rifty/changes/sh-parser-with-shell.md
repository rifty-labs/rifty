### Changed

- A sandbox without cross-origin isolation loads 6.7 KB (gzip) less at its start: the parser of `sh` comes with the shell, on the first `sh`.
- What rifty lacks in a sh file a program starts (`umask`, `cmd &` …) is on that child's stderr, status 1. Lost by the host: a run whose program did not catch the throw of `spawn` failed with a `NotImplementedError` (`feature: 'shell.builtin'`); now the name is on the child's stderr only, and the run ends with the program's own status, 0 if it ignores the child.
