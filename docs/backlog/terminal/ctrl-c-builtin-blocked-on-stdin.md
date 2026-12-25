---
area: terminal
status: draft
title: Ctrl+C and a hang-up end a shell builtin that ignores the abort signal (stdin readers, git network ops)
created: 2026-12-18
why: A builtin that does not observe `ctx.signal` keeps running after Ctrl+C (the terminal stays busy, no exit) and holds a tab-close hang-up until the 60 s owner ack deadline fails it; `cat` with no file and `git fetch/pull/push` are reachable today
code: [packages/workbench/src/workers/pty-server.ts, packages/workbench/src/glue/pty-client.ts, packages/shell/src/commands/cat.ts, packages/shell/src/commands/wc.ts, packages/shell/src/commands/git.ts]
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

A user action reaches it. In Chromium, a line typed in a Workbench terminal (`stdinIsTTY`), main
`eea725b18d`, 2026-12-25: `cat`, `wc -l`, `grep x` and `cat | wc -l` print `^C` and stay, past 4-8 s;
a second Ctrl+C or Enter does not free them, Ctrl+D after Ctrl+C does (SIGINT). `run.stop()`, with
stdin a terminal or not: the same. Beside them `sleep 30` ends in 1 ms, `node -e
"process.stdin.resume()"` in 3 ms. `timeout 60 cat` waits on the same read. Without COI not
reachable: a command there has no open input (`cat: missing argument`), and `sleep 30 | cat` stops
in 4 ms.

Same class, abort ignored outright: `git` network ops (`doNetwork` in
`packages/shell/src/commands/git.ts`; `runGit` checks the signal only on entry,
and no other builtin does network). Ctrl+C on a slow `git fetch/pull/push`
waits for it (`pty:signal` has no deadline). A tab close hangs up, but the
owner acks `pty:close` only after the run ends (`#shutdown` awaits `run.done`),
so past the client's 60 s ack deadline (`DEFAULT_ACK_TIMEOUT_MS`,
`pty-client.ts`) `ProjectTerminal.close()` rejects and the Playground shows
"Terminal close failed" while git finishes at the owner. Kept loud on purpose
(the command did not end); compat ⚠️ row "Closing a busy Workbench terminal
tab (hang-up)". Row: `pty-server.test.ts` "a hang-up of a builtin that ignores
the abort rejects ProjectTerminal.close() at the ack deadline" (a registered
builtin awaiting a release, `ackTimeoutMs` 50).

## Question

- Expected but not verified: the builtin ends and the run reports 130, as with bash under
  a PTY. That needs a pinned oracle: command, output and version.
- Should every builtin observe `ctx.signal` (git network: abort its transport
  requests), or should the owner end a builtin that does not?
- Which builtins are affected? `head`, `tail` and `grep` also read stdin
  (`readAllStdin` / `stdin.read()`), but only `cat` was probed.
- What does Ctrl+C do to input that is queued but not yet read? Linux flushes
  the queue on INTR unless NOFLSH is set. This needs the same oracle.
- Does the line discipline of #915 (not on main yet) own this path once it lands?
