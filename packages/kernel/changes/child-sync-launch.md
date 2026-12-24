### Added

- `ProcessManager.watchCallerSize(caller, listener)`: the terminal size of a Worker blocked on its ring, for the process it waits for.
- `@riftydev/kernel/internal`: `borrowWorkerInput(caller)` lends such a Worker's stdin to that process.

### Removed

- `ProcessManager.spawnInheritedWorker`. A synchronous child is an ordinary Worker process of the realm that answers the caller.
