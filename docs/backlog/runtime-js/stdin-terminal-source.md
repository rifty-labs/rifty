---
area: runtime-js
status: draft
title: Distinguish terminal stdin from a pipe when constructing the process stream
created: 2026-12-16
why: A terminal prompt should exit after one answer while a pipe reader must keep Node's refill and EOF behavior.
sources: [docs/public/compat/process.md, docs/backlog/runtime-js/reference/child-stream-stdin/pause/README.md, docs/backlog/terminal/raw-stdin-deferred-items.md]
code: [packages/runtime-js/src/builtins/process-stdin-reader.ts, packages/workbench/src/glue/child-terminal.ts, packages/shell/src/shell.ts]
---

## Context

ADR-0619 landed the source through shell stages and redirection
(`ctx.terminalInput`) and Node's zero high water mark for terminal input only.
Left: inherited launches (a child of a terminal program) and removing the
temporary reading mark for pipes, then re-checking the A/B sequences.


Direct prompts, sh and inherited launches all held
after one answer when stdin used ordinary pipe refill. Giving every input
a zero high water mark truncated a pipe at 65,536 of 65,539 bytes when a
listener called `read()` once per readable event. See the [terminal
probes](reference/child-stream-stdin/pause/README.md#terminal-input).

In #814 `stopStdinOnPause` marks the stream as reading during delivery.
This prevents an automatic refill from reviving a paused prompt.
[Decision 39](reference/child-stream-stdin/pause/README.md#operations-inside-the-first-data-handler)
records the cost on pipes. Without the mark, the same 8,400-cell
WorkerInput comparison against Linux Node 24.16.0 eliminated both A
(early exit after pause) and B (reading on after pause, an empty read and
a new reader). The remaining 2,388 rows had the same events in a different
order, including close before iterator completion.

Carry the input source through shell stages, redirection and inherited
launches. Use Node's zero high water mark only for terminal input, retain
the pipe default elsewhere and remove the temporary reading mark.
Keep the five one-answer prompts and 12 inherited handoffs working.
Check the [pipe sequences](reference/child-stream-stdin/pause/sequence.cjs)
again without the A and B exceptions. This source distinction does not
enable raw mode or watch shortcuts.
