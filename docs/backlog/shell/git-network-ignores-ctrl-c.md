---
area: shell
status: draft
title: "Ctrl-C and a closed tab end `git fetch`, `pull` and `push` at once"
created: 2026-12-18
why: "On a slow remote Ctrl-C waits for the transfer, and closing the tab reports `Terminal close failed` after 60 s"
code: [packages/shell/src/commands/git.ts, packages/workbench/src/workers/pty-server.ts, packages/workbench/src/glue/pty-client.ts]
---

## Context

`doNetwork` in `git.ts` does not look at `ctx.signal`; `runGit` checks it on entry only. The run has
`awaitAbortSettlement: true`, so the shell waits for the verb.

- Ctrl-C and Stop on a slow `git fetch/pull/push` wait for it (`pty:signal` has no deadline).
- A closed tab hangs up, but the owner acks `pty:close` once the run ended: past the client's 60 s
  (`DEFAULT_ACK_TIMEOUT_MS`) `ProjectTerminal.close()` rejects and the Playground shows "Terminal
  close failed" while git finishes at the owner. Loud on purpose. Row: `pty-server.test.ts` "a
  hang-up of a builtin that ignores the abort rejects ProjectTerminal.close() at the ack deadline".

What a killed push has published already: `killed-git-goes-on.md`.
