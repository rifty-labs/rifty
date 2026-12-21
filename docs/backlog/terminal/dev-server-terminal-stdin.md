---
area: terminal
status: draft
title: A node-server project's `npm run dev` typed in the Workbench terminal gets the terminal as its stdin
created: 2026-12-18
why: Node's `npm run dev` child reads the PTY (`isTTY` true, keys reach it); rifty runs a node-server project's `dev` as the owner dev-server child, with non-TTY stdin and no terminal input, so a dev server that reads keys never sees them
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, docs/public/compat/process.md]
code: [packages/workbench/src/workers/owner-child-dev-server.ts, packages/workbench/src/workers/workbench-project-runtime.ts, packages/workbench/src/glue/child-terminal.ts]
---

## Context

Finding (#915 review). `npm run dev` on a node-server project, whose `dev` is
the template's exact command (`directNodeServerCommand`), does not spawn
npm → sh → node: `workbench-project-runtime.ts` routes it to the owner
dev-server child (`owner-child-dev-server.ts`), which builds its bootstrap
with `childTerminalBootstrap(params)` without `stdinIsTTY` and wires no stdin
pump and no `onTtyMode`. Any other script (a Vite project's `vite`) runs
through the nested shell (`runNestedShellCommand`), which passes the run's
`ctx.terminalInput` on. Expectation pinned as the gap:
`workbench-project-runtime.test.ts` "runs node-server npm dev …" (a typed
line, `stdinIsTTY: true`; the child gets `stdinIsTTY: false`).

Live Node 24.16.0 under a Linux PTY: `npm run` child prints
`[process.stdin.isTTY, process.stdout.isTTY]` → `[true,true]`
(`rifty-npm-pnpm-research/terminal-tty/review/gemini/probe_ntty2b.out`).

Not closed by the worker-child TTY inheritance work (`t3/terminal-tty-inherit`):
this child is not a guest `child_process` spawn.

stdout/stderr (PR #982 review, code trace; repro not run): the child's `NodeProcess(spec)` keeps
bare writers (`makeStdioWriter` sets no `TTY_STREAMS`), and the child calls neither
`runNodeEntry` nor `refreshRuntimeJsProcessBuiltin`, so with `stdoutIsTTY: true`
`applyTtyShape` sets `isTTY` but not the `tty.WriteStream` prototype: no `getColorDepth`/
`hasColors`, and `util.styleText` takes the bare `isTTY` path. Repro to run: the template's
exact `dev` (`directNodeServerCommand`) printing `[process.stdout instanceof
require('tty').WriteStream, typeof process.stdout.getColorDepth]` (Node under a PTY:
`[true,"function"]`).

## Next

Give the dev-server child the run's `ctx.terminalInput` exactly as the node
executor does (pump + `control:tty-mode` + restore), flip the test expectation
with its PTY reading, browser proof: a node-server dev script reading a key gets it.
