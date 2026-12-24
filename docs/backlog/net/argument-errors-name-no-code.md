---
area: net
status: draft
title: Argument errors of net and http print no code
created: 2026-12-24
why: Node's print `TypeError [ERR_INVALID_ARG_TYPE]: …` in `String(err)` and the stack; net's and http's have the code only as `err.code`, so a log or a snapshot of one differs
sources: [Node v24.16.0 and parity-runner probe 2026-12-24, review of PR 1027]
code: [packages/net/src/http/client-headers.ts, packages/io/src/internals/bindings.ts]
---

## Context

`String(err)` of `http.request({ method: 5 })`, Node 24.16.0:
`TypeError [ERR_INVALID_ARG_TYPE]: The "options.method" property must be of type string. Received type number (5)`;
rifty: the same without ` [ERR_INVALID_ARG_TYPE]`, in the first line of `err.stack` too. `code`, `name`,
`message` and `instanceof TypeError` agree. Every error made by `nodeError` in `client-headers.ts`.

## Next

Take the classes from the realm's one copy, `nodeInternals('internal/errors').codes` (ADR-0661), in place
of the hand-written makers. RED first: a parity row printing `String(err)` for one error of each code.
