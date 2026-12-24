### Fixed

- COI: programs that wait for a child and exit with it (`cross-env`, script runners) leave no Worker behind (#1412), and a child's file, SQLite and process requests no longer pass through its parents (ADR-0666).
- COI: a server started with `spawn` answers while its parent waits in `execSync('node client.js')` or for a SQLite lock, whatever its handler does: reads files, starts or ends a `worker_threads` Worker. Before, both waited for each other. Not yet a server started through a shell (`exec()`, `shell: true`).
- COI: a line a `worker_threads` Worker of a `spawn` child writes to stdout or stderr (pino's transports do) no longer waits for the child's parent, nor is lost when the parent, blocked meanwhile, then ends the child.
