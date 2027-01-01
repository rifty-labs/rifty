### Fixed

- A shell command that waits for a program in a `child_process` shell (git over its hook, `npx`) is a process of the table while it waits, the program under it, as `ps` and `process.ppid` show on Linux; the program hears each signal once.
