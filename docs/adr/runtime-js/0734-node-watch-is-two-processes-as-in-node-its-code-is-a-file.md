# ADR 0734: node --watch is two processes, as in Node; its code is a file

Status: Accepted (manager's decision, by the user's delegation)
Date: 2026-12-28

> TL;DR: the process started with `--watch` watches, its child runs the program and names its modules over
> IPC. Both halves are `watch-mode.js`, read by the option alone.

## Context

`"dev": "node --watch server.js"` exited 1. What a program can see of Node's watcher: its own pid and parent, a
fresh process an edit, `WATCH_REPORT_DEPENDENCIES` in its environment and so in its children's, the messages
`watch:require` and `watch:import` in a parent that forks with that environment, the kill signal and the wait for it.

## Decision

1. The watcher is a port of Node v24.16.0's `lib/internal/main/watch_mode.js` and `files_watcher.js` over the
   public `child_process`, `fs` and `process`. No restart inside one process: port, timers, memory and signals
   would need a second, invented end of a program.
2. `fork` stands where Node calls `spawn` with an `'ipc'` slot, which rifty refuses
   (`backlog/runtime-js/spawn-ipc-stdio-slot`). The child is the same. `--watch-path` has no channel, as in Node.
3. The reports wrap the loader's seams (`resolve`, `loadSync`, `published`) once, when the process starts with
   the variable. Without it a load pays one check of a field in CommonJS `require`, none in ES modules.
4. Both halves are a first-use file (ADR-0640), 3.7 KB gzipped: the start set has the reader alone.
5. The launcher hands the watcher its program as typed, behind `--` in `execArgv`: `argv[1]` is the resolved path
   and Node names, and starts, the typed one.
6. `--watch` and `--watch-path` in `NODE_OPTIONS` are refused by name. Node 24.16 takes them, the child inherits
   them, and each watcher starts the next one without end. The isolate host starts no process: refused there too.

## Consequences

- Files are watched by path (`fs.watch`, compat `fs.md`), Node on Linux by inode: an editor that saves by a rename
  restarts the program each time here, once in Node.
- Node aborts at Ctrl+C after `--env-file-if-exists` of a missing file (closing its watcher); rifty exits.
- `--watch_path=src` watches; Node 24.16 leaves it in the child's line, and each child starts one watcher more.
- Rejected: `NODE_OPTIONS` with the option taken off for the child: behaviour Node does not have.
