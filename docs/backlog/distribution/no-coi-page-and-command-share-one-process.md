---
area: distribution
status: draft
title: "On no-COI the embedder's page and a command are one process: an answer of the page's server holds the command, its end cuts the page's work"
created: 2027-01-01
why: "`sandbox.runtime.eval` and a project command share one Worker and one `process` (ADR-0418 §5); what a command waits for and what its end takes is told by time, not by whose it is, where Node's page is another process"
user_story: "As an embedder whose page serves from `runtime.eval`, I want to run a project command while a client reads a long answer, but today the command waits for that answer, and Stop replaces the Worker with my server in it"
sources: [docs/adr/distribution/0418-no-coi-project-files-and-invocation-commands.md, docs/public/compat/process.md, tests/no-coi/no-coi-shared-with-page.spec.ts]
code: [packages/net/src/builtins.ts, packages/net/src/port-registrations.ts, packages/workbench/src/workers/no-coi-project-command.ts, packages/runtime-js/src/internal/node-process-globals.ts]
---

## Context

Only the no-COI SDK, and only after a `sandbox.runtime.eval`. Chromium, 3 runs a cell where no other number is given;
a command's own end, Stop, `exit()`, a throw, a throw in a tick.

**A command is held (loud).** The page has a server; a request reaches it while `node main.cjs` (a 100 ms timer) runs.
The command ends when that answer does; an answer that never closes (an event stream) holds it until a Stop. Node: the
command ends by itself, the server is another process. Cause, by reading: `openProgramNet` counts every connection opened
since the program started as the program's (`packages/net/src/builtins.ts`).

**Stop, `exit()` or a throw beside an answer begun meanwhile (loud).** Status and files stand, the Worker is replaced, the
page's server goes with it.

**Beside an answer that was open before the command** (main 8d12a8fedf, 2027-01-01, 14 ways to go on × Stop, `exit()`, a
throw, a throw in a tick). The four silent ones again on main 2227e85790, 2027-01-01, × Stop, `exit()`, a throw: 3 of 3 each,
pinned in `no-coi-shared-with-page.spec.ts`:

| The answer goes on by | Then |
|---|---|
| `setInterval`, one `setTimeout`, a `MessagePort` message, a web stream, `fs.watch`, an outward `fetch` or `http.get`, a child | the Worker is replaced |
| a chain of `setTimeout`s, a chain of `setImmediate`s, a `net` socket's data, `WebAssembly.compile` | **silent: it never ends, the Worker stays** |
| an `unref`'d timer, the next request | it comes whole |

When the command ends by itself the answer of the `net` socket hangs too; with `fs.watch` the command waited past 6 s; the
others hold the command and come whole.

**A `SIGINT` listener of the page takes a command's Stop (loud).** `runtime.eval("process.on('SIGINT', () => {
process.exitCode = 9; })")`, then a command with no listener of its own is stopped: one with a 400 ms timer runs to its
end and exits 9, a server does not end and the Worker is replaced after 1 s, status `null`. Node: 130 at once. The
command starts with a copy of the realm's listeners (`captureNodeProcessIdentity`).

Tried and not merged: #2157 (a hold knows its server: an answer over the page's own timer still held the command), #2226
(the page's work carries its owner in the async frame: each round of review found one more place that takes work at a
command's end and did not ask whose it was; an answer then hung in silence where main replaces the Worker), #2160 (Stop
to children and the page's listeners, in one).

## Question

What tells at a command's end whose a resource is, in one place that everything it takes goes through, so that nothing is
cut unasked? RED first, against Node with the page as another process; no answer may hang where main replaces the Worker.
Runnable matrices with main's tables: the B12 evidence, `b12-owner/acceptance/` (kept outside the repo).
Apart from it, a smaller one: may a command start without the page's `process` listeners (Node: it has none)?
