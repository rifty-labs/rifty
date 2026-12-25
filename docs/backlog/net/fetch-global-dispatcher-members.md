---
area: net
status: draft
title: "undici's `getGlobalDispatcher()` has no `compose()` and no events"
created: 2026-12-25
why: "`setGlobalDispatcher(getGlobalDispatcher().compose(interceptors.retry()))` is undici's documented way to add retries; here it is a `TypeError` that names no gap"
sources: ["PR #1029 review, 2026-12-25"]
code: [packages/runtime-js/src/builtins/fetch/network.ts]
---

## Context

rifty fills `Symbol.for('undici.globalDispatcher.1')` and `.2` with an object of `dispatch`, `close` and `destroy`
(ADR-0676). Node's is an `Agent`: also `compose`, `on('connect' | 'disconnect' | 'connectionError' | 'drain')`, `stats`,
`closed`, `destroyed`. A composed dispatcher is a custom one, which guest `fetch` rejects (`fetch.dispatcher`).
