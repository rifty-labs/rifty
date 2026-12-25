---
area: runtime-js
status: draft
title: A `MessageChannel` whose two ends go to two Workers by the constructor — a named throw, Node connects them
created: 2026-12-24
why: "Node: `new Worker(f, { transferList: [port1] })` and `new Worker(g, { transferList: [port2] })` talk directly, and the end of one thread closes the other's port; rifty throws `NotImplementedError('worker_threads.Worker.transferList.MessagePort')`, or `MessagePort.transfer.kept` when the second end goes by `postMessage`"
sources: [PR 1485 review 2026-12-24, docs/adr/runtime-js/0653-receivemessageonport-reads-a-byte-log-beside-a-port-moved-at-construction.md, docs/adr/kernel/0666-a-spawn-child-s-worker-is-created-served-and-ended-by-the-realm-that-answers-its-parent-s-requests.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/internal/message-port-ref.ts, packages/runtime-js/src/builtins/worker_threads-kernel.ts, packages/kernel/src/hosted-worker.ts]
---

## Context

Without the refusal (PR 1485 at 97d2b0ebc) both Workers started and messages were lost: a thread that
only listens on its end is not held by it and ends; one held by a port whose creator kept nothing never
ends. In Node a listening port holds its thread until the other end closes, and a thread's end closes
its ports. Chromium tells a port neither.

With one end kept, the kept end's `close()` says it: a last message only the two ends know
(ADR-0653 §6). That needs a living realm that closes. A thread that is terminated, throws or drains
says nothing, whichever ends the creator had.

Who knows: the owner. It constructs and ends every Worker, threads and `spawn` children at any depth
(ADR-0647, ADR-0666), so a thread's end reaches it whatever its cause and whoever is blocked.

No program that needs it is known: piscina, tinypool, synckit and esbuild keep one end.

## Question

Does the owner keep the pairs? The way it would go: a pair gets an id at its first move; the owner is
told which thread each end is in (the constructor's init frame, a `postMessage` that lists a port);
when a thread ends, the owner tells the realm of the other end, after the messages already posted,
and that realm closes the port (its listener stops holding, `'close'` could fire). The same notice
would end the hold of a kept end whose thread died, and lift the ceilings of ADR-0447 (`ref()` on a
split pair) and `MessagePort.close-event`. Open: the order of that notice against messages on the
port, which do not pass through the owner.
