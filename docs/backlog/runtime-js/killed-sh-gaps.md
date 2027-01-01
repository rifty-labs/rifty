---
area: runtime-js
status: draft
title: What a killed `sh` leaves behind differs from Node's in a few cases
created: 2026-12-26
why: "a signal ends `sh` alone since PR #1492; where rifty's `sh` is not dash's process, or does not know who holds its pipes, the parent sees another end"
user_story: "As a program that runs `spawn('node server.js > server.log 2>&1', {shell: true})`, I want `'close'` right after `kill()`, but today it waits for the server."
sources: [docs/public/compat/process.md, docs/backlog/shell/reference/a33-signal-readings.md, docs/adr/kernel/0634-a-pid-names-a-live-process-of-the-project-and-is-not-used-again-in-a-stored-one.md]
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
| `kill(pid, 'SIGINT')` on `bash -c "sh -c 'CMD'; echo st=$?"` (CMD `sleep 2`, `env X=1 node h.cjs`, `printf '1\n2\n' \| xargs -n1 node h.cjs`), 2027-01-01 | bash waits for its child, which never got the signal, and goes on: `st=0`, `st=9`, `st=123` | `bash` dies of SIGINT; under xargs the second program still starts (`shell/reference/a33-signal-readings.md`; declared rows `sh in bash … SIGINT to the sh` in `tests/integration/shell-command-in-child-sh.parity.test.ts`) |
| `kill(pid, 'SIGINT')` on `sh -c 'printf "1\n2\n" \| xargs -n1 node h.cjs; …'`, 2027-01-01 | dash waits: xargs runs both programs, then dash dies of SIGINT | `sh` dies of SIGINT, xargs starts no second program (same file) |
| `kill(pid, 'SIGTERM')` on `sh -c 'git commit -q -m second; echo st=$?'` while a hook runs that will exit 0, 2027-01-01 | dash dies, git goes on: its next hooks run, the commit is made | git stops when the hook has ended, no commit (declared row `SIGTERM to the sh` in `shell-command-in-child-sh.parity.test.ts`) |
| `kill(pid, 'SIGTERM')` on `sh -c './start.sh'`, a bash file with `exec node h.cjs`; the same under a `bash -c` that has more to do, 2027-01-01 | the shell dies alone, `h` never hears it | `h` hears it: the file's `exec` takes the place of the shell above (declared rows `a bash file that execs h0 …`, `shell-command-in-child-sh.parity.test.ts`). A `bash -c` whose last command it is: as live |
| `kill(-pid, 'SIGTERM')` on `bash -c './start.sh'`, a bash file with `exec node h.cjs`, `h` exits 0 of it, 2027-01-01 | one process, `h`: `0` | `h` hears it and exits 0, the caller reads `SIGTERM`: the kernel ends the shell `exec` replaced as a process of the tree (declared rows `a bash file that execs h0 …, SIGTERM`, same file) |
| `kill(gitPid, 'SIGTERM')` on the git of `sh -c 'git commit …; echo st=$?'` while its hook runs, 2027-01-02 | git is gone, `st=143` at once; the hook goes on alone | `st=143` once the hook has ended; till then `ps` lists git and `kill -0` finds it |
| a bash file or `bash -c` under a program's `sh -c`: `kill $$` (TERM, KILL, INT with no trap), `ps` for `$$`, 2027-01-02 | it is a process: it dies, its EXIT trap runs | `kill: (2) - No such process`, it goes on: its `$$` is a number of its shell's alone, 2 in each new `sh` (declared rows ``its `$$` ``, `shell-command-in-child-sh.parity.test.ts`). Looking there after the machine's table had a restart script kill itself by an older pid file (PR #2331, taken back): it needs a pid of the machine's |
| a bash git hook that does `kill $$` | the hook dies, git exits 1 (`error: … died of signal 15`) | git dies of it, no commit: that bash has git's process (declared rows, same file) |
| `exec timeout 20 git commit`, `bash -c 'timeout 20 git commit'`, `spawn('timeout', ['20', 'git', …])`, a hook's `process.ppid` | git, under `timeout` | the `timeout` itself: git has no process of its own there (declared rows `the tree: …`) |
| the program probes its dead `sh` with `process.kill(pid, 0)`, COI | `ESRCH` | `true`: the root ledger keeps the record for the tree's end |
| `spawn('exec node server.js', {shell: true})`, then `pkill -f server.js` | one process: `SIGTERM` once | `ps` lists `sh` and the program, both match: `SIGTERM` twice, so a `once('SIGTERM')` listener is cut by the second. `pkill -x sh` ends the program too; `exec pkill -f x` finds the `sh` it replaced, itself |
| `npm run server &`, then `pkill -f server` (or `kill $(pgrep -f server)`), the script `node server.js` | `SIGTERM` once: npm's own goes to the script's `sh` | twice: the job passes its signal to its programs (`shell-processes.ts`), and `pkill` sends them their own. A `once` listener was not cut in 3 runs of 3 |
| `sh start.sh` with `exec node server.js` in it, a Worker of its own | the row is `node server.js` | the row stays `sh start.sh`: `pkill -f start.sh` finds it, `pkill -f server.js` does not |
| `spawn('timeout', ['10', 'node', 'x.js'])` ended by `SIGKILL` (GNU 9.7) | the program goes on | it ends too, as on `main` |
| the program writes to a pipe `exec` closed at its `timeout` | `EPIPE` | the bytes are dropped |

## Next

First row: `Fd.own` (shell `fds.ts`) knows which outputs of `sh` a program holds; `ChildProcess` counts every pipe
as held (`orphans`). `streams.expose` is the parent's view and does not answer it.

The `exec` row: `ProcessManager.replaced` is known to the realm that runs `sh` only. The root ledger, which answers `ps`,
has to learn it (a frame as `process.caught-signals`) and list the program under the pid of its `sh`.
