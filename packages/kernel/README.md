# @riftydev/kernel

Process manager (PID table), signals, scheduling, IPC primitives.

Skeleton — full implementation in M6.

One `ProcessManager` per realm: `globalProcessManager`. It answers every process call of the realm's Workers
(start, signal, list, `ps`, `kill`), so a program under a second one reaches the first one's process of the
same pid. The class is exported for its type and for tests.
