---
area: terminal
status: draft
title: `npm run dev` started from the Workbench terminal gets the terminal as its stdin
created: 2026-12-18
why: Node's `npm run dev` child reads the PTY (`isTTY` true, keys reach it); rifty's owner dev-server child has non-TTY stdin and no terminal input, so Vite's `h + enter` shortcuts and any dev script that reads keys never see them
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, docs/public/compat/process.md]
code: [packages/workbench/src/workers/owner-child-dev-server.ts, packages/workbench/src/workers/workbench-project-runtime.ts, packages/workbench/src/glue/child-terminal.ts]
---

## Context

Finding (#915 review). `npm run dev` on a node-server or Vite project does not
spawn npm → sh → node: `workbench-project-runtime.ts` routes it to the owner
dev-server child (`owner-child-dev-server.ts`), which builds its bootstrap
with `childTerminalBootstrap(params)` without `stdinIsTTY` and wires no stdin
pump and no `onTtyMode`. Expectation pinned as the gap:
`workbench-project-runtime.test.ts` "runs node-server npm dev …"
(`stdinIsTTY: false`).

Live Node 24.16.0 under a Linux PTY: `npm run` child prints
`[process.stdin.isTTY, process.stdout.isTTY]` → `[true,true]`
(`rifty-npm-pnpm-research/terminal-tty/review/gemini/probe_ntty2b.out`).

Not closed by the worker-child TTY inheritance work (`t3/terminal-tty-inherit`):
this child is not a guest `child_process` spawn.

## Next

Give the dev-server child the run's `ctx.terminalInput` exactly as the node
executor does (pump + `control:tty-mode` + restore), flip the test expectation
with its PTY reading, browser proof: Vite's `h + enter` prints its help.
