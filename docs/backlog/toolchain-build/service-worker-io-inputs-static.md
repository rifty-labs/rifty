---
area: toolchain-build
status: draft
title: A source that enters the service worker is told by CI alone, not before the push
created: 2026-12-29
why: one import in an io module can put Node's primordials into `sw.js`; the pre-push stage is green, CI reds after 8 minutes in two jobs
sources: [https://github.com/rifty-labs/rifty/pull/1996]
code: [tests/integration/no-coi-sw-compositions.test.ts, tools/checks/no-coi-start-io.mjs, packages/service-worker/src/sw.ts, packages/io/src/loopback.ts]
---

## Context

`preview-redirect.ts` takes `isLoopbackUrl` of io (#1910). In #1996 that function's module began to use `isIPv6`:
`node-primordials.ts` came with it, `sw.js` grew from 53 469 to 76 571 bytes. `pnpm pr:check` was green. CI told of it
twice: `check:es-floor` over the built `sw.js` (build), and `no-coi-sw-compositions.test.ts`, which holds the list of
every source of both service workers (node lane).

## Next

That list's half that needs no import of the worker (two esbuild builds from sources, 80 ms in all) as a check of the
static stage, as `check:no-coi-start-io` is for the no-COI owner. Red first: `isLoopbackUrl` through `isLoopbackHost`.

Till then: a change to an io module the service worker reads → that one test file before the push.

Owner: toolchain-build. Trigger: the next such red in CI.

Dedup: `es-floor-syntactic-checker-limits.md` is about reads that checker does not see, not about when it runs.
