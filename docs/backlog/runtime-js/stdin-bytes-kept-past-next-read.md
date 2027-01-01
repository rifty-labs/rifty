---
area: runtime-js
status: draft
title: "Three stdin paths still keep a source's bytes past its next read"
created: 2027-01-01
why: a source that fills one buffer again gives wrong bytes there with status 0, as B42's readers did
code: [packages/runtime-js/src/builtins/child_process-under.ts, packages/shell/src/commands/xargs.ts, packages/shell/src/commands/_sed.ts, packages/shell/src/traps.ts]
---

## Context

`StdinReader.read` (`@riftydev/shell`): the bytes are the reader's until the source's next read, whoever
makes it. Found in the review of PR #2261 (B42), the same on main 30df356868 and the PR; Node 24.16.

1. `copyStdin` (`child_process-under.ts`; a program's `node` child with no Worker route) writes each chunk
   to the child's pipe and reads on without waiting; past the pipe's room (146176 bytes) the chunks wait
   there by reference. Probe: `spawnUnder` with the real `SameRealmStdinPipe`, a stand-in for the spawn, the
   child reading 30 ms late; of 200000 bytes, 4096 or 65536 a read, all come, some of them wrong from one
   buffer that the source overwrites whole once its input ended, none from new buffers; 1000 and 65536 bytes
   are right from both. No user path found: the sources seen there (`StdinQueue`, `SyncChildInput`, an
   inherited fd 0) hand out bytes of their own.
2. Two commands at once on one source: `exec 3<&0; sed -n p <&3 & sed -n p; wait`, the same with
   `xargs -n1 echo <&3 & cat` and `cat -n <&3 & cat -n`, a host's reader of 48 characters, 8 a read. From one
   buffer lines are lost and doubled in 20 runs of 20, `cat -n` too, which copies: the next read starts
   before the first reader has its bytes. From new buffers 0 of 20.
3. `readByShell` (`traps.ts`) under `. /dev/stdin`: a key that comes in the turn a read answers runs the INT
   trap while the chunk is held. `trap 'read x; echo trap:$x' INT; . /dev/stdin`, a line a read: from one
   buffer the held line is run as the one the trap read, 5 runs of 5 with the key 0 or 2 microtasks after
   the read's call; from new buffers it is right, and from both with the key 3 to 5 after.

Right from one buffer: the copy loop of an inherited stdin in `child_process-worker.ts` (400000 bytes into
the kernel's port writer, which copies), `makeStdinReader` and the kernel's `WorkerInput` (84 runs).

Dedup: no item names `copyStdin` or two readers of one stdin; `shell/filters-answer-at-stdin-end` is when
they answer.

## Next

1: owner runtime-js. 2 and 3: owner shell, with one copy in the stdin wrapper; for 2 a copy alone is not
enough, the reads have to queue.
