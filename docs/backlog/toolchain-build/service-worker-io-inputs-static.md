---
area: toolchain-build
status: draft
title: What the service worker takes of io is checked by no static stage
created: 2026-12-29
why: one import in an io module can put Node's primordials into `sw.js`, and only `check:es-floor` of the build stage tells, by the builtins it names; a file without one passes there too
sources: [https://github.com/rifty-labs/rifty/pull/1996]
code: [tools/checks/no-coi-start-io.mjs, tools/checks/es-floor.mjs, packages/service-worker/src/sw.ts, packages/service-worker/src/preview-redirect.ts, packages/io/src/loopback.ts]
---

## Context

`preview-redirect.ts` takes `isLoopbackUrl` of io (#1910). In #1996 that function's module began to use `isIPv6`:
`node-primordials.ts` came with it, `sw.js` grew from 53 469 to 76 571 bytes. `pnpm pr:check`, the pre-push stage, was
green; CI's `build` red after 8 minutes, `check:es-floor` over the built `sw.js`.

`check:no-coi-start-io` holds such a list for the no-COI owner's start graph: esbuild from sources in
memory, its inputs against the named io modules.

## Next

The same for `packages/service-worker/src/sw.ts`: every `packages/io/` input with bytes in the output is one of a
list, today `preview-protocol.ts`, `loopback-host.ts`, `loopback.ts` (17 files in all). Measured on #1996: 45 ms with
esbuild's metafile. Red first: `isLoopbackUrl` through `isLoopbackHost` again.

Owner: toolchain-build. Trigger: the next PR that touches an io module the service worker reads.

Dedup: `es-floor-syntactic-checker-limits.md` is about reads the checker does not see, not about when it runs.
