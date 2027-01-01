---
area: runtime-js
status: draft
title: On no-COI the page's work that reaches no frame of the page still holds the running command and can cost the Worker
created: 2026-12-31
why: ADR-0748 gives the page's timers, immediates and server holds an owner by the async frame; work of the page that the frame does not reach, or that rifty holds the loop for by another counter, still holds a command and, cut at its end beside an open answer, costs the Worker, where Node's page is another process
sources: [docs/adr/runtime-js/0748-no-coi-work-carries-its-owner-in-the-async-frame-the-page-s-is-none-of-a-command-s.md]
code: [packages/runtime-js/src/builtins/timers.ts, packages/net/src/port-registrations.ts, packages/workbench/src/workers/no-coi-program-core.ts]
---

## Context

2026-12-31 (B12, ADR-0748): the page's own timers and immediates, and its server's connection holds, are
the page's wherever its frame reaches (`tests/no-coi/no-coi-stop.spec.ts` rows "beside a command"). Not
reached, so of no known owner (ADR-0748 item 3; compat process.md "The page's work beside a no-COI command"):

- no frame of the page (ADR-0636 table, "no store"): `MessagePort` messages, web stream callbacks,
  `WebSocket`/`BroadcastChannel` events; the top level of an ES module the page imports (the loader
  evaluates it after awaits of its own: probed 2026-12-31, an owner around `runNodeEntry` reaches a
  CommonJS entry's top level, timers and continuations, none of an ES module entry); an `eval` under another name; a function with
  `for (await using …;;)`;
- a frame, another counter: an `import()` under way (`pending-imports.ts`), its `http`/`fetch` requests to a server of the realm,
  and its `http` requests outside
  (a proxy: the command waits, Stop replaces the Worker; run in the review of PR #2226): the client sends after an `await` of
  rifty's own, without its frame (`client-request.ts` `#dispatch`), so `askedHere` takes it for a program's. Seen: `runtime.eval` opens a server
  whose handler asks another of the realm by `http.get` and waits, `node main.cjs` beside it with a 150 ms timer ends
  when that answer does. A second request over a kept-alive connection to the page's server is such a client too;
- a server it opens from such a callback (a `MessagePort`'s), open and with no answer under way: a command's `exit()`,
  throw or Stop closes it and the Worker stays, as on main (`tests/no-coi/no-coi-page-cuts.spec.ts`; Node: no);
- not checked: its `https` servers (`servePage` asks itself over TLS; a probe of B12 round 2), `WebSocket` clients.

The command's own, the page pays: stopped, or exiting, with its request to the page's server unanswered, it
costs the Worker and that server (as before ADR-0748; its dead code could still be called: B18).

Also open, same root: an uncaught error, rejection or `process.exit()` of the page ends the running command;
`getActiveResourcesInfo()` of a command loses `Timeout`s of its own beside a client request of the page
(`clientConnections`); by the code: the page's console during a command writes to the command's output
(`installConsole` per command).

**The first for a creation frame**: an answer of the page carried on by an `unref`'d timer in no frame, when a command
beside it ends of itself, costs the Worker; on main the command waited (`no-coi-own-end.fault.test.ts`,
`no-coi-page-cuts.spec.ts`). An `unref`'d child started in no frame: the same (run in the review of PR #2226).

Read in the review of PR #2226: an error of the page's handler during a command leaves its answer open
(a command's run hides the console's global `require`, so a handler that calls it then throws); a listener the page put
on `process` goes with a command's end (B13).

## Question

Which of these does the frame's owner settle (a creation frame for `MessagePort`, web streams,
`WebSocket`; the page's owner on the loader's own continuation), and which needs a carrier of its own? RED first, per row, against Node with
the page as another process.
