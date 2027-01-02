---
area: runtime-js
status: draft
title: A same-realm child that ends in its first turn loses or reorders what it wrote to an inherited output, a file or another child's stdin
created: 2027-01-02
why: a CLI run with `stdio: 'inherit'` or into a log file that prints and calls `process.exit()` at once shows nothing, where Node prints it
sources: [docs/public/compat/process.md, tests/browser-unit/same-realm-non-pipe-output.spec.ts, tests/browser-unit/fixtures/same-realm-non-pipe-main.ts, "PR #2309 and its review"]
code: [packages/runtime-js/src/builtins/child_process.ts, packages/runtime-js/src/builtins/child_process-exec.ts]
---

## Context

Chromium, SDK `createSandbox` without `toolchain`. B44 changed only a `'pipe'` the parent's program reads (`spawnViaSameRealm`, the one choice
by kind); every other sink keeps main's code (by reading: each write waits for a turn of the parent's). Browser-unit
`same-realm-non-pipe-output`, 112 rows, 20 runs a row by hand: Node v24.16.0, main `ed02364895`; the branch equals main in all 112; `DECLARED`
in `fixtures/same-realm-non-pipe-main.ts` lists the 46 that are not Node's. Examples; the child prints `o1`, `e1`, then `o2`, `e2` and ends:

| sink | `exit(3)` in its body | in a tick, then ends by itself | in a tick, then `exit(3)` |
|---|---|---|---|
| `'inherit'`, `process.stdout`, fd 1 of a nested parent | Node `o1 o2` / `e1 e2`; main none | main `o2 o1` / `e2 e1` | main `o2` / `e2` |
| the root's own stdout (stderr `'ignore'`) | Node `o1o2`; main none | main `o2o1` | main `o2` |
| an fd for stdout | Node `o1 o2`; main none | main `o2 o1` | main `o2` |
| an fd for both streams; a file a grandchild inherits | Node `o1 e1 o2 e2`; main none | main `o2 e2 o1 e1` | main `o2 e2` |
| another child's stdin, both streams | Node all four; main none | main `o2 e2 o1 e1` | main `o2 e2` |
| the non-`'pipe'` stream of a child whose other stream is a `'pipe'` (file or another child's stdin) | main none | reordered | the tick's line only |

- A file the parent also writes, reads or truncates in a tick, a promise job or `'spawn'`, the child ending by `exit(3)` in its body: Node
  finds the child's lines; main none.
- Another child's stdin whose `write` the program replaced: Node never calls the wrapper. Main: a writer that prints in its body and ends by
  itself calls it twice (a wrapper that throws: nothing arrives); one that calls `exit(3)` in its body: 0 bytes arrive (Node 6).
- `'ignore'` and a `fs.WriteStream` answer as Node; so does the `'pipe'` stream beside one of these.

## Question

Which delivery gives these sinks Node's answer without the order and timing losses PR #2309's four review rounds found (a file written
late for the child's next line, a shared file reordered and truncated, a replaced `write` called after the parent's `'exit'`)?
