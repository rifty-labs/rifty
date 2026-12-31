---
area: runtime-js
status: draft
title: Atomics.wait a program kept before a late port sleeps without the named refusal
created: 2026-12-29
why: a thread that took `const { wait } = Atomics` before `receiveMessageOnPort` gave it a port, posts to that port and at once waits without a timeout, sleeps for ever and says nothing; through `Atomics.wait` itself it gets `NotImplementedError('worker_threads.receiveMessageOnPort.post')`
sources: [docs/adr/runtime-js/0653-receivemessageonport-reads-a-byte-log-beside-a-port-moved-at-construction.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/internal/message-port-late.ts]
---

## Context

`Atomics.wait` is replaced only while a port read synchronously has a post to send, so that no other wait pays for it.
A copy taken before is the engine's own. No program known does all three (2026-12-29): piscina, synckit and
`sync-message-port` call `Atomics.wait(…)` where they wait.

## Next

Owner runtime-js. Trigger: a real program that hangs so. Then: the replacement from the thread's start, its cost measured.
