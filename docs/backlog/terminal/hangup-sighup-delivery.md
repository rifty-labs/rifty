---
area: terminal
status: draft
title: Closing a Workbench terminal tab delivers SIGHUP to a Node program, as a real terminal does
created: 2026-12-18
why: Under a real terminal a hang-up runs `process.on('SIGHUP')` (and the program reads EOF first), so a program can save state or exit cleanly; in rifty the program's Worker is terminated as by SIGTERM and no handler runs
sources: [docs/public/compat/process.md (row "Closing a busy Workbench terminal tab (hang-up)"), PR #928 R2 review (Claude Opus 5.5)]
code: [packages/workbench/src/workers/pty-server.ts, packages/workbench/src/glue/run-foreground-child.ts, packages/runtime-js/src/builtins/process.ts, packages/shell/src/shell.ts]
---

## Context

Oracle, 2026-12-18, Node v24.16.0, Linux (WSL2). `python3 -I hup.py "$(which node)" /tmp/hup.log`:
the program runs under `pty.fork`, logs to a file, and the master is closed
once it prints `READY`.

```python
import os, pty, sys, time, json
NODE=sys.argv[1]; LOG=sys.argv[2]
def run(src):
    if os.path.exists(LOG): os.remove(LOG)
    pid, fd = pty.fork()
    if pid == 0:
        os.execv(NODE, [NODE, '-e', src, LOG])
    out=b''
    while b'READY' not in out: out += os.read(fd, 1024)
    os.close(fd)
    _, st = os.waitpid(pid, 0)
    sig = os.WTERMSIG(st) if os.WIFSIGNALED(st) else None
    code = os.WEXITSTATUS(st) if os.WIFEXITED(st) else None
    return sig, code, open(LOG).read() if os.path.exists(LOG) else ''
log="const fs=require('fs');const L=process.argv[1];const w=s=>fs.appendFileSync(L,s+'\\n');w('READY');"
print('nohandler', run(log+"process.stdin.on('data',()=>{});process.stdin.on('end',()=>w('END'));console.log('READY')"))
print('handler', run(log+"process.stdin.on('data',()=>{});process.stdin.on('end',()=>w('END'));process.on('SIGHUP',()=>{w('SIGHUP');w('handler');process.exit(7)});console.log('READY')"))
```

Output (`(signal, exit code, log)`):

```
nohandler (1, None, 'READY\n')
handler (None, 7, 'READY\nEND\nSIGHUP\nhandler\n')
```

- No handler: the program dies by signal 1 (SIGHUP); a shell reports 129.
- With `process.on('SIGHUP', …)`: stdin `'end'` arrives first, then the
  handler runs, and the program exits with the code the handler chooses.

rifty at `f80b618e3`: `PtySessionActor.#shutdown` aborts the run. For a Node
program, `runForegroundChild` stops the stdin pump and calls
`handle.kill('SIGTERM')`. The Worker is terminated and no listener runs (only
`SIGUSR2` reaches a guest listener; `docs/public/compat/process.md`). The run
reports `{ signal: 'SIGTERM' }` with shell status 130: the shell maps any
aborted run to 130 (`exitCodeOverride = SIGINT_EXIT`, `packages/shell/src/shell.ts`),
the same override as `docs/backlog/distribution/no-coi-stop-sigint-listener-status.md`. Compat row:
⚠️ "Closing a busy Workbench terminal tab (hang-up)".

## Question

- Can SIGHUP reach a guest `process.on('SIGHUP')` listener through the same
  path that delivers SIGUSR2? A listener-less program must still end by SIGHUP
  (status 129), and a handler's chosen code must survive the shell's 130
  override.
- Should the hang-up give the program a grace period before the kill (a
  handler may run async work), and how long? Linux does not escalate on its
  own, so the program can outlive the terminal.
