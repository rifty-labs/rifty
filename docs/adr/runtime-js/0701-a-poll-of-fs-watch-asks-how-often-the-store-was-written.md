# ADR 0701: A poll of fs.watch asks how often the store was written

Status: Accepted
Date: 2026-12-27

> TL;DR: the owner counts the writes of its store; a poll of `fs.watch` or `fs.watchFile` asks for that number and reads
> the tree only when it moved.

## Context

`fs.watch` compared snapshots of the whole watched tree every 250 ms, each `stat` and `readdir` an exchange with the
owner (~25 µs with isolation, ~1 ms without). A dev server left open read its project for ever.

## Decision

1. **One place.** The owner's composition counts on the raw store (`countWrites`), below every view: a program, its
   children and threads, `sh`, `git`, npm, the editor, `sandbox.fs`, install claims all end there. The methods are
   replaced on the store object itself, so a holder of the raw store counts too. A call that throws counts: it may have
   changed a part. Counting starts as the store is installed, before the first view over it: no file is open
   earlier, so none writes past the count.
   A view that shows another tree with nothing written, a package mounted into it, adds to the number of its realm
   (`countMount`).
2. **One question.** `fs.writes` on the `fs.*` channel, the same with isolation and without; a Worker of a guest passes
   it on. `null`, a host that counts nothing (the isolate host, `createSandbox` without `toolchain`) = the poll looks
   each time, as before. An owner that does not answer in time ends no program: that poll looks. Each file of
   `watchFile` asks for itself, so hundreds of them (chokidar's `usePolling`) win little: a question instead of a `stat`.
3. The number is taken before the look, and kept only after a full one: a write during a look, between `watch()` and the
   first poll, or seen by the halfway poll of the files alone, shows at the next. A read moves nothing a poll compares: the
   store keeps the access time as it was (Node's `watchFile` does not hear of a read either).
   A read the owner gave no answer to (without isolation: the Service Worker's 504, `noCoiOwnerUnanswered`; with it a read
   waits) is no removal: that watcher tells nothing, the others do, and the next tick looks again. Any other error is an
   answer: a directory too large to be listed (`backlog/runtime-js/readdir-of-large-directory-over-ring`) reads as empty. A directory whose first
   look had no answer compares with the next one: a write between the two is not told.
4. No full look "to be sure": without isolation one of a few thousand files takes seconds. Instead a test runs every way
   to write (`tests/browser-unit/watch-writes.spec.ts`, `tests/no-coi/no-coi-watch-writes.spec.ts`, live-Node program),
   and `write-count.test.ts` does not compile while a member of a store or of its open file is not placed as a read or a
   write.
5. One number for the whole store, not one per directory: a write would have to find every watched ancestor, a rename and a
   link two, and a mistake there loses an event. The price is named: a write anywhere makes every poll look, so while
   something writes all the time (a build cache) nothing is won, and nothing lost.

What a watcher reports, and when, is otherwise unchanged. Measured idle, share of a core, the same build with every poll
looking → with the number (AMD 9950X, Chromium of Playwright, 2026-12-27; an empty page 1 %): jest 29 `--watchAll` on 60 files
101 → 1.8 %, without isolation 12.8 → 0.6 %; `next dev` on 1 000 files 25 → 3.6 %; `tsc --watch` on 60 files 7.8 → 2.2 %;
vite on 60 files 6.4 → 3.0 %.

## Alternatives

- The owner's `treeRevision` (ADR-0276): it exists with isolation only, and misses a removal that failed half way.
- The number in shared memory: no question at all, but a buffer through the kernel's spawn, and nothing without
  isolation. A question is ~25 µs, 8 times a second.
- The owner sends paths to watchers: right for a native-like watcher, needs a subscription per process and an order
  against the program's own writes. The number does not stand in its way.
