---
area: runtime-js
status: draft
title: Same-realm children share the parent's `dns` result order
created: 2026-12-28
why: A child on a host without isolation reads the order its parent set, and leaves its own to the parent.
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/null-net-stubs.ts, packages/runtime-js/src/builtins/util.ts]
---

## Context

Found in the review of PR #1939, older than it. The parent calls `dns.setDefaultResultOrder('ipv4first')` and spawns a child
that prints `dns.getDefaultResultOrder()` and sets `ipv6first`; the parent prints its own order when the child has closed.
Linux Node v24.16.0: `verbatim`, `ipv4first`. rifty in one realm: `ipv4first`, `ipv6first`.

`orderOf` (`null-net-stubs.ts`) keeps one order, of the realm's last started program; a same-realm child starts none.
`util.deprecate` keys its state by the child's `process` there (`sameRealmCallbacks`). `lookup` reads no order, so only the
getter tells.
