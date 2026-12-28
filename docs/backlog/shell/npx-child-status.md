---
area: shell
status: draft
title: "An installed program that kills itself ends the Workbench npx by signal"
created: 2026-12-28
why: "A terminal client sees a signalled command where npm returns a numeric failure status."
sources: [docs/public/compat/package-tooling.md, tests/browser-unit/local-npx.spec.ts, tests/browser-unit/fixtures/npx-oracle.ts]
code: [packages/shell/src/commands/npx.ts, packages/workbench/src/workers/npm-image.ts]
---

## Context

Chromium, fallback npm image, 9a215f8f13. In the local `probe` of
`npx-oracle.ts`, run `process.kill(process.pid, 'SIGTERM')` at the end.
`npx probe` on Node 24.16.0 / npm 11.21.3 prints `Terminated`, exits 143.
The Workbench terminal reports `{code:null,signal:'SIGTERM'}`. Without COI
`project.run` reports 143. Distinguish cancellation of the whole command
(`local-npx.spec.ts`).

Separate observation for the image route in both modes. With the unmodified
probe, `npx -c probe` exports `npm_config_workspaces_update=""` from the
fallback image's `workspaces-update=false` setting. Clean npm 11.21.3 omits it.
The setting protects rifty's install (compat, npm commands beside rifty's install).

No match for the signal case in backlog titles, code links, traps or declined concepts.
