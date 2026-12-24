---
area: kernel
status: draft
title: A thread of a `spawn` child that writes to fd 1/2 waits while the child's parent is blocked
created: 2026-12-24
why: In Node the pipe takes the write; here the thread stands still until the parent yields, and a line of a thread terminated meanwhile is lost
user_story: As a dev whose script spawns a server that logs from a worker thread and runs `execSync('node client.js')` against it, I want the thread to go on after its log line, but today it waits for my script
sources: [docs/adr/kernel/0666-a-spawn-child-s-worker-is-created-served-and-ended-by-the-realm-that-answers-its-parent-s-requests.md]
code: [packages/kernel/src/thread-output-rpc.ts, packages/kernel/src/hosted-worker.ts, packages/kernel/src/worker-process.ts]
---

## Context

The child's main thread writes into its own channel to the parent and goes on, its parent blocked or not. A
thread's write goes to the host, which hands it to the parent and answers once the parent has shown it behind
what the child had written: the child may end right after, and nothing else holds its output open.

Chromium Workbench, 2026-12-24: the child writes with `fs.writeSync(1)`, then makes a file its busy parent
looks for. Main thread: found, 2 of 2. Thread: not found in 5 s, 2 of 2. Node 24.16.0: found, both.

## Direction

The host answers while the pipe has room (64 KiB), marks the write with the child's committed count, and the
parent shows it at that place and settles the child after the last of them.
