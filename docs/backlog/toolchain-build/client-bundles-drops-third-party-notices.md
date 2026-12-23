---
area: toolchain-build
status: draft
title: test:client-bundles deletes THIRD_PARTY_NOTICES.md from the checkout's dist and packs without it
created: 2026-12-23
why: After `pnpm test:client-bundles` the tree's `dist` is no longer what `build:libs` makes, and the tarballs it proves lack a file the published ones carry.
sources: [no-COI bench boot pairs PR (branch t3/no-coi-bench-boot-pairs), docs/process/traps.md no-coi-bench-dist-rebuilt]
code: [tests/integration/workbench-packed-consumer.mjs, tools/publishing/third-party-notices.mjs]
---

## Context

`workbench-packed-consumer.mjs` `main()` rebuilds with `pnpm -r --filter <name>... run build`
(each package's tsup, `clean: true`), then `pnpm pack`. `build:libs` ends with
`node tools/publishing/third-party-notices.mjs --write`, which writes `dist/THIRD_PARTY_NOTICES.md`;
the packed consumer never runs it. Measured 2026-12-23 on `cfeae82a3`, Node 24.16.0: after
`pnpm build:libs` 824 files under `packages/*/dist` + `tools/shadow-registry/dist`; after
`pnpm test:client-bundles` (exit 0) 818 — gone: `THIRD_PARTY_NOTICES.md` of io, net, runtime-js,
ts-language-service, workbench, shadow-registry; every other file byte-equal. `build:libs` again:
byte-equal to the first build (deterministic).

## Question

Should the packed proof pack what publish packs (run the notices step after its build, or build
through `build:libs`), and should it leave the checkout's `dist` as it found it?
