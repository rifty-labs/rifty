### Fixed

- A shell command that waits for a program in a `child_process` shell (git over its hook) is a process of the table while it waits, the program under it, as `ps` and `process.ppid` show on Linux; the program hears each signal once. The same for the blocked caller's (`spawnSync`, `execSync`). Killed hard (SIGKILL), it leaves its program running.
