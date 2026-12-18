---
area: terminal
status: draft
title: Ctrl+C ends a shell builtin blocked reading the terminal
created: 2026-12-18
why: In a Workbench terminal, `cat` with no file waits on terminal input; Ctrl+C aborts the run's signal but not its stdin, so the read never ends, no exit comes and the terminal stays busy
code: [packages/workbench/src/workers/pty-server.ts, packages/shell/src/commands/cat.ts, packages/shell/src/commands/wc.ts]
---

## Context

Observed 2026-12-18 on branch `t3/terminal-close-hangup` (base main `0f1419411`), probe:
a real `createPtyServer` + `Shell`, `pty:exec` `cat`, then `pty:signal` SIGINT
20 ms later. Output: `SIGINT on cat: HUNG after 2s [ 'pty:ready', 'pty:run-ready' ]`,
so there was no `pty:exit`. `PtySessionActor.signal()` only calls
`run.controller.abort()`. `cat`/`wc` read `ctx.stdin` through `readAllStdin` until it returns `null`,
and nothing ends that queue on a signal. The run is started with
`awaitAbortSettlement: true`, so the shell waits for the builtin.

Closing the tab is the way out: the terminal-close-hangup PR ends the run's stdin
on a hang-up. The `pty-server.test.ts` row "ProjectTerminal.close() resolves when
the hang-up lands while Ctrl-C waits on a blocked reader" covers it: `stop()`
on a reading `cat` settles with SIGINT once the session hangs up.
Ctrl+C was kept out of that PR. Re-run at `f80b618e3` (Node v24.16.0; bundle as
in `docs/backlog/playground/session-close-pre-admission-run-rejects.md`): Ctrl+C
alone leaves `cat` blocked, the hang-up ends it.

```ts
import { Shell } from '@riftydev/shell';
import { createPtyClient } from 'work/glue/pty-client.ts';
import { createProjectTerminal } from 'work/workbench/project-terminal.ts';
import { createPtyServer } from 'work/workers/pty-server.ts';
void (async () => {
  const client = createPtyClient({ send: (f) => queueMicrotask(() => void server.handleFrame(f)) });
  const server = createPtyServer({ makeShell: () => new Shell({ cwd: '/', env: {} }), send: (f) => queueMicrotask(() => client.onFrame(f)) });
  const terminal = createProjectTerminal({ id: 's1', port: { ...client, closed: new Promise(() => {}), isAlive: () => true } as never });
  const run = terminal.run('cat');
  await run.ready; await new Promise((r) => setTimeout(r, 20));
  let settled = 'pending';
  run.stop().then((e) => (settled = JSON.stringify(e)), (e) => (settled = 'rej ' + e.message));
  await new Promise((r) => setTimeout(r, 2000));
  console.log('after Ctrl-C 2s:', settled);
  await terminal.close();
  await new Promise((r) => setTimeout(r, 50));
  console.log('after hang-up:', settled);
  process.exit(0);
})();
```

```
after Ctrl-C 2s: pending
after hang-up: {"code":null,"signal":"SIGINT"}
```

A user action reaches it: run `cat` in a Workbench terminal and press Ctrl+C.
Not yet observed in a browser.

## Question

- Expected but not verified: the builtin ends and the run reports 130, as with bash under
  a PTY. That needs a pinned oracle: command, output and version.
- Which builtins are affected? `head`, `tail` and `grep` also read stdin
  (`readAllStdin` / `stdin.read()`), but only `cat` was probed.
- What does Ctrl+C do to input that is queued but not yet read? Linux flushes
  the queue on INTR unless NOFLSH is set. This needs the same oracle.
- Does the line discipline of #915 (not on main yet) own this path once it lands?
