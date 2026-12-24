### Changed

- COI: a `spawn` child's Worker is created, served and ended by the realm that answers its parent's requests, as a `worker_threads` Worker's is (ADR-0666). It starts, reads its stdin and files and takes a signal while its parent is blocked, frees what it held (a SQLite lock) when it ends, and none outlives its parent: before, a parent that killed a child or exited with it could keep both Workers until the page closed. `process.exit()` returns to nothing queued in a process that has children too.

### Removed

- `hasSpawnedWorker`, `markRealmExiting`, `SpawnWorkerResult.release()`, the `cascade` field of `control:kill-tree`: no realm but the host ends a Worker.
