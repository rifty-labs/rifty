---
area: distribution
status: draft
title: "On no-COI the embedder's page and a command are one process: an answer of the page's server holds the command, its end cuts the page's work"
created: 2027-01-01
why: "`sandbox.runtime.eval` and a project command share one Worker and one `process` (ADR-0418 §5); what a command waits for and what its end takes is told by time, not by whose it is, where Node's page is another process"
user_story: "As an embedder whose page serves from `runtime.eval`, I want to run a project command while a client reads a long answer, but today the command waits for that answer, and Stop replaces the Worker with my server in it"
sources: [docs/adr/distribution/0418-no-coi-project-files-and-invocation-commands.md, docs/public/compat/process.md, tests/no-coi/no-coi-shared-with-page.spec.ts]
code: [packages/net/src/builtins.ts, packages/net/src/port-registrations.ts, packages/runtime-js/src/builtins/timers.ts, packages/workbench/src/workers/no-coi-project-command.ts, packages/runtime-js/src/internal/node-process-globals.ts]
---

## Context

Only the no-COI SDK, and only after a `sandbox.runtime.eval`. Chromium, main 93c2a836ff, 2027-01-01, 3 runs a cell where no
other number is given. Pinned: `tests/no-coi/no-coi-shared-with-page.spec.ts` (what is not says so). Node: the page's server
is another process, no end of the command touches it. Below, `s` is the response of a server the page made by
`runtime.eval`, its head sent; the command is a timer of 100 ms (its own end), or a 1 s interval and, 200 ms after its first
output, a Stop, `exit(3)`, a throw or a throw in a tick.

**A command is held (loud).** A request reaches the page's server while the command runs. The command ends when that answer
does; one that does not end held it for the 6 s it was watched, until a Stop. Cause, by reading: `openProgramNet` counts every
connection opened since the program started as the program's (`packages/net/src/builtins.ts`).

**Stop, `exit()` or a throw beside an answer begun meanwhile (loud).** Status and files stand, the Worker is replaced, the
page's server goes with it: the answer is cut, the next request gets 503. (Not pinned: the files, a throw
in a tick.)

**Beside an answer that was open before the command**, by what the answer waits for. What brings the event about, where it is
not itself the way, is on an `unref`'d timer of 900 ms: a timer that holds the loop would be measured in its place.

| The answer goes on by | Stop, `exit()`, a throw, a throw in a tick | The command's own end |
|---|---|---|
| `setInterval`; `setTimeout(() => s.end(), 900)`; a `MessagePort` message; `fs.watch`, closed by its event; `fetch` or `http.get` to another server of the page; the `'exit'` of `node -e 'setTimeout(() => {}, 900)'`; a chain of `WebAssembly.compile`s | the Worker is replaced (not pinned) | waits for the answer, which comes whole (not pinned) |
| a chain of `setTimeout`s, `const go = () => (asked ? s.end() : setTimeout(go, 50))` | **silent: it never ends, the Worker stays**; an early Stop replaces the Worker (below) | waits for the answer, which comes whole (1 run, a chain that ends by itself after 900 ms; not pinned) |
| a chain of `setImmediate`s, the same | the same | the same |
| the data of a `net` socket, `net.connect(…).on('data', () => s.end())` | **silent: it never ends, the Worker stays** | **the same** |
| an `unref`'d timer; `reader.read()` of a web stream; the page's next request | it comes whole | it comes whole, the command does not wait |

"Never ends": still open 1.5 s after it was asked to end, where an answer on an `unref`'d interval of 50 ms had ended; in one run
still open after 10 s, where each chain would be over in 900 ms. The moment, for the two chains (15 runs a cell, a Stop so long after the command's first output):

| Stop after | `setTimeout` chain: silent / Worker replaced | `setImmediate` chain |
|---|---|---|
| 0 ms | 0 / 15 | 0 / 15 |
| 1 ms | 2 / 13 | 11 / 4 |
| 5 ms | 3 / 12 | 15 / 0 |
| 20 ms | 1 / 14 | 15 / 0 |
| 200 ms | 15 / 0 | 15 / 0 |

At 200 ms `exit()`, a throw and a throw in a tick: silent 15 of 15 in both. The `net` socket: silent 15 of 15 in each of
these moments and ends, and when a command of 200 ms ends by itself. An earlier `exit()` or throw: not measured.

Cause. Timers: a link armed while the command runs is cleared with the command's own (`clearTimersSince`,
`packages/runtime-js/src/builtins/timers.ts`). Immediates: a turn that comes while the command's process is ending runs nothing
(`runImmediateTurn`, same file). A build without the one or the other alone replaces the Worker: the chain is then alive at the
command's end, and `terminalExit` (`no-coi-project-command.ts`) takes `activeRefs() > 0` for the command's; by reading, so does a
link armed before the command, hence the early Stop. Without that too the answer comes whole. Sockets: a command's end closes the
page's as well (`endSockets` in `endNet`, `packages/net/src/builtins.ts`); a build without it ends the answer whole.

**A `SIGINT` listener of the page takes a command's Stop (loud).** `runtime.eval("process.on('SIGINT', () => {
process.exitCode = 9; }); void 0")`, then a command with no listener of its own is stopped: one whose timer ends within the
second runs to its end and exits 9; one that runs on (an interval) is ended by a new Worker after 1 s, status `null`. Node:
130 at once. Not pinned: `once` does the same; with an empty listener the first exits 0; with `() => process.exit(7)` both
exit 7 at once; a `SIGTERM` listener changes nothing (130). The command starts with a copy of the realm's listeners
(`captureNodeProcessIdentity`).

Tried and not merged: #2157 (a hold knows its server: an answer over the page's own timer still held the command), #2226
(the page's work carries its owner in the async frame: each round of review found one more place that takes work at a
command's end and did not ask whose it was; an answer then hung in silence where main replaces the Worker), #2160 (Stop
to children and the page's listeners, in one).

## Question

What tells at a command's end whose a resource is, in one place that everything it takes goes through, so that nothing is
cut unasked? RED first, against Node with the page as another process; no answer may hang where main replaces the Worker.
The same for `runBin`: `distribution/no-coi-run-bin-in-its-own-worker`.
Apart from it, a smaller one: may a command start without the page's `process` listeners (Node: it has none)?
