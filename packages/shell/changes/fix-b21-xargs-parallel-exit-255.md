### Fixed

- `xargs -P N` (N ≠ 1) starts nothing more after a command that exited with 255 or was killed by a signal while xargs yielded to the event loop, as GNU xargs; one more command used to start.
