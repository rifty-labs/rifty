---
area: runtime-js
status: draft
title: "The fatal report of a thrown Proxy runs two traps Node's does not"
created: 2026-11-23
why: a program that throws a Proxy whose `getOwnPropertyDescriptor` or `getPrototypeOf` trap never returns hangs the report (isolate: to the deadline) where Node prints and exits 1
sources: [PR-421-external-review-round-3, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/fatal-report.ts, packages/io/src/util/proxy-identity.ts]
---

## Context

`runCode` against `node -e` (v24.16.0), 2026-12-24, after ADR-0663: a Proxy in an error's property or `cause`
and a thrown Proxy with an empty handler print as Node, no trap run. Left:
`throw new Proxy(new Error('boom'), { <trap>(){ for(;;); } })` with `getOwnPropertyDescriptor` or
`getPrototypeOf`: Node exits 1, rifty times out (`isErrorLike`'s `instanceof`, `errorStack`'s read of
`message`). `get` there and `getPrototypeOf` on a `cause` hang in Node too.

## Question

Should the report read the recorded target (`proxy-identity.ts`)? Kill condition: a program that throws a Proxy.

## Challenge

challenge: 2026-11-23 — finding capture; no premise critic (README §Challenge)
