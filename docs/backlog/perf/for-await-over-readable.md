---
area: perf
status: draft
title: "An empty `for await` over a Readable costs 14 % more than before ADR-0636"
created: 2026-12-23
why: the loader saves and restores the async context at each suspension, in the program's loop and in Node's stream iterator
sources: [docs/adr/runtime-js/0636-asynclocalstorage-keeps-its-store-across-await-by-a-source-rewrite.md]
code: [packages/io/src/util/async-context.ts, packages/runtime-js/src/module-loader/async-context-rewrite.ts]
---

## Context

Node 24.16.0, 40 000 objects of an object-mode `Readable`, empty body, CPU of a warm process, main
87e1190c1 and #1056 side by side, 8 pairs: 9.2 → 10.1 ms, +14 % (95 % +6…+21), 22 ns an object.
With an `AsyncLocalStorage` in use, alternating runs: 9.2 → 14.1 ms, +53 %. `pipeline` of a file and
Express do not differ from main.

## Next

Trigger: a program whose time is this loop. Not enough by itself: calls instead of `new` (measured,
no gain).
