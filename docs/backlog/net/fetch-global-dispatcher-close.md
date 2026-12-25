---
area: net
status: draft
title: "undici's `getGlobalDispatcher()` has no `close()` or `destroy()`"
created: 2026-12-25
why: "`await getGlobalDispatcher().close()` before exit is common cleanup in programs over npm `undici`; it resolves in Node, here it is a `TypeError` that names no gap"
sources: ["PR #1029 review, 2026-12-25"]
code: [packages/runtime-js/src/builtins/fetch/network.ts]
---

## Context

rifty fills `Symbol.for('undici.globalDispatcher.1')` and `.2` with an object that has only `dispatch`
(ADR-0676). In Node `close()` waits for the requests under way, `destroy()` ends them, and later ones reject
`ClientClosedError` / `ClientDestroyedError`. The `Dispatcher` events (`connect`, `disconnect`, …) and `compose()`
are missing too.
