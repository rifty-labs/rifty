### Fixed

- COI: a parent blocked in `Atomics.wait` or a loop finds a `node` child it started with `child_process.spawn` running, and `process.kill()` reaches that child; nothing queued runs after `process.exit()` in a process that has started children or threads (ADR-0666).
- COI: `child.stdin.destroy()` with a write under way fails that write with `ECANCELED` before `'close'`, as Node does, and ends the child's input; before, the write went on and the input never ended.
- A `child_process` child whose Worker could not start or died without an end emits `'close'` after `'error'`; before, `'close'` never came.
