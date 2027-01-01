---
area: runtime-js
status: draft
title: What a killed `sh` leaves behind differs from Node's in a few cases
created: 2026-12-26
why: "a signal ends `sh` alone since PR #1492; where rifty's `sh` is not dash's process, or does not know who holds its pipes, the parent sees another end"
user_story: "As a program that runs `spawn('node server.js > server.log 2>&1', {shell: true})`, I want `'close'` right after `kill()`, but today it waits for the server."
sources: [docs/public/compat/process.md, docs/adr/kernel/0634-a-pid-names-a-live-process-of-the-project-and-is-not-used-again-in-a-stored-one.md]
code: [packages/runtime-js/src/builtins/child_process-child.ts, packages/runtime-js/src/ipc/exec-sync-handler.ts, packages/shell/src/fds.ts]
---

## Context

Found by the review of PR #1492 (2026-12-26) against Node 24.16.0 and dash 0.5.12.

| case | Node | rifty |
|---|---|---|
| `node out.cjs > log 2>&1; echo after`, `sh` killed | `'close'` 2 ms after the kill | with the program's end (2.2 s), COI and no-COI. `main` before the PR: 6 ms, the program cut with `sh` |
| `spawn('sh', ['script.sh'])` killed, COI | the program under it goes on | ends with it: the `sh` is a Worker (`child_process-worker-route.ts`), no `childrenOutlive` |
| `spawnSync(line, {shell: true, stdio: 'ignore', timeout: 1700})`, the program kills its `sh` | returns at once, no error | returns at the timeout with `ETIMEDOUT` |
| `child.kill('SIGINT')` on `node plain.js; echo after` | dash waits for its program, no `'exit'` yet | `'exit'` SIGINT at once |
| the program probes its dead `sh` with `process.kill(pid, 0)`, COI | `ESRCH` | `true`: the root ledger keeps the record for the tree's end |
| `spawn('exec node server.js', {shell: true})`, then `pkill -f server.js` | one process: `SIGTERM` once | `ps` lists `sh` and the program, both match: `SIGTERM` twice, so a `once('SIGTERM')` listener is cut by the second. `pkill -x sh` ends the program too; `exec pkill -f x` finds the `sh` it replaced, itself |
| `npm run server &`, then `pkill -f server` (or `kill $(pgrep -f server)`), the script `node server.js` | `SIGTERM` once: npm's own goes to the script's `sh` | twice: the job passes its signal to its programs (`shell-processes.ts`), and `pkill` sends them their own. A `once` listener was not cut in 3 runs of 3 |
| `sh -c 'exec env X=1 node k.cjs'`, `sh -c "exec bash -c 'exec node k.cjs'"`, `sh -c 'exec timeout 20 node k.cjs'`, `bash -c 'node k.cjs'` (bash gives its last program its process), `SIGTERM` to the group, k exits 4 on it | `4 null` | `null SIGTERM`: only a shell's own `exec` is known to give its place away (PR #2247) |
| `sh -c "bash -c 'exec node k.cjs'; echo after"`, `f() { exec node k.cjs; }; echo t \| f`, `SIGTERM` by the pid of the `sh` | `null SIGTERM`, k unheard | k hears it, the line goes on. The second line under no-COI `runBin`, `startBin`: so to the group too (`no-coi-stop.spec.ts`) |
| `git commit` whose hook is `#!/bin/bash` with `exec node h.cjs`, h exits 0 on `SIGINT`, sent by git's pid | `null SIGINT`, no commit | `0 null`, committed: the hook's bash has git's pid (`_git-hooks.ts`). To the group, as Ctrl-C, no commit |
| `sh start.sh` with `exec node server.js` in it, a Worker of its own | the row is `node server.js` | the row stays `sh start.sh`: `pkill -f start.sh` finds it, `pkill -f server.js` does not |
| `spawn('timeout', ['10', 'node', 'x.js'])` ended by `SIGKILL` (GNU 9.7) | the program goes on | it ends too, as on `main` |
| the program writes to a pipe `exec` closed at its `timeout` | `EPIPE` | the bytes are dropped |

## Next

First row: `Fd.own` (shell `fds.ts`) knows which outputs of `sh` a program holds; `ChildProcess` counts every pipe
as held (`orphans`). `streams.expose` is the parent's view and does not answer it.

The `exec` row: the root ledger, which answers `ps`, knows the replacement by a shell's own `exec` (`ProcessRecord.placeTaken`, by
`process.replaced`); `ps` has to read it and list the program under the pid of its `sh`.
