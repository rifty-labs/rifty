---
area: runtime-js
status: draft
title: Generated sets can ship `internal/errors` without the `format` it reads lazily
created: 2026-12-18
why: the slicer cannot see `lazyInternalUtilInspect().format`; a reachable `%`-message error then throws TypeError instead of itself
sources: [docs/adr/runtime-js/0580-node-events-is-node-v24-16-0-s-lib-events-js-generated-with-keepnames-on-every-host.md]
code: [tools/publishing/node-module-set.mjs, tools/publishing/generate-node-readline.mjs, tools/publishing/generate-node-perf.mjs]
---

## Context

Node's `internal/errors` builds the message of an `E()` code whose message is a string with
arguments through `lazyInternalUtilInspect().format` (a call inside the constructor and in
`getMessage`). The `node-module-set.mjs` slicer (ADR-0575, shared by ADR-0580's sets) follows
static reads only. Where a set slices Node's own `internal/util/inspect` (events, perf, readline),
`format` stays out unless the set's `wants` names it. Hit in readline:
`new ERR_USE_AFTER_CLOSE('readline')` threw `TypeError: Function.prototype.apply was called on
undefined`; fixed there by naming `format` in `wants` (`generate-node-readline.mjs`).

The six sets (checked 2026-12-18):
- streams, webstreams: `internal/util/inspect` is rifty's binding, not sliced
  (`generate-node-streams.mjs` names this lazy read; `packages/io/src/streams/node/bindings.ts`
  supplies `format`), so their `%` errors (`ERR_STREAM_DESTROYED`, `ERR_MISSING_OPTION`) build.
- perf: reachable (`throw new ERR_INVALID_THIS(className)`); safe only by a hand-written
  `wants: format` (`generate-node-perf.mjs`).
- events: defines `ERR_INVALID_THIS`, `ERR_UNKNOWN_SIGNAL` with no call site; not reachable.
- comparisons: no lazy `format` read.

No user-visible failure today; the next sliced set or a Node bump that reaches such an error, with
`wants` missing `format`, fails only at runtime. Dedup: git grep `lazyInternalUtilInspect` /
`slicer` over docs/backlog, traps.md, ADR §Declined — no match.

## Question

Which carrier keeps a reachable `%`-message `E()` from shipping without `format`: a generator
check (a set whose kept `internal/errors` defines a `%` string message must export `format`), the
slicer treating the lazy read as a static one, always keeping `format` with `internal/errors`, or
rifty's `internal/util/inspect` binding as streams/webstreams do?
