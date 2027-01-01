---
area: net
status: draft
title: "no-COI: after `process.exit()` with an outside upgrade socket open the next `node` of the command is refused"
created: 2027-01-01
why: "`node a.cjs && node b.cjs` without cross-origin isolation, where `a.cjs` calls `process.exit(0)` with an outside `ws` connection open: `b.cjs` does not run, the command ends 1 with `no-coi.nodeAfterLiveExit`; Node runs it"
user_story: As a developer whose page cannot send COOP/COEP, I want a script that exits with its `ws` connection open to be followed by the next one, but today the command stops there
sources: ["#2251 review (C34), 2027-01-01: Chromium 148.0.7778.96 against Node v24.16.0; main 5782de5bc8 alike with the socket open or `destroy()`ed, refused after `unref()`"]
code: [packages/workbench/src/workers/no-coi-project-command.ts, packages/net/src/builtins.ts]
---

## Context

`a.cjs` upgrades an `http.request` to a server outside and calls `process.exit(0)` in `'upgrade'`, or at the first message;
the command is `node a.cjs && node b.cjs`.

| before `process.exit(0)` | Node | rifty, no-COI | main before C34 |
|---|---|---|---|
| nothing: the socket is open | `b.cjs` runs | refused by name, status 1 | the same |
| `socket.unref()` | `b.cjs` runs | as Node | refused by name, status 1 |
| `socket.destroy()` | `b.cjs` runs | as Node | as Node |

`terminalExit` counts the realm's refs (`activeRefs() > 0`) before `net.end()` closes the program's outside sockets, so the
socket's hold reads as work that outlives the program.

## Next

Close the program's sockets ahead of the count, as `endHttp` does for its requests. Rows: the three above, and a program
with a pending import beside the socket, which must still be refused.
