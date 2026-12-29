---
area: toolchain-build
status: draft
title: "`node --test` in the in-process parity runner counts a file as a test"
created: 2026-12-29
why: A parity case of `node --test` with a process per file prints another report than Node, though the browser prints Node's
sources: ["PR #1999", docs/public/compat/test.md]
code: [tools/node-parity-runner/src/run-in-rifty.ts]
---

## Context

`t.test.cjs` with one test, `node --test t.test.cjs`, at 2454463532. Node v24.16.0: `tests 1`, `pass 1`. The parity runner:
a line of the file itself and `tests 2`, `pass 2`. Chromium, Workbench terminal and the no-COI SDK with a Service Worker:
`tests 1`, `pass 1`, the same lines as Node's.

Not traced: the runner's children may give their report as text, not as the messages the parent reads. Until then such a case
belongs to the browser rows (`node-test-project.spec.ts`), and `--test-isolation=none` to parity.
