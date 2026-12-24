### Fixed

- COI: a parent blocked in `Atomics.wait` or a loop finds its `child_process.spawn` child running, and `process.kill()` reaches that child; nothing queued runs after `process.exit()` in a process that has started children or threads (ADR-0666).
