---
area: service-worker
status: draft
title: SDK preview on a page outside the narrowed rifty Service Worker scope
created: 2026-12-20
why: '`serviceWorkerScope` (#914) lets no-COI children work from a page the SW does not control, but preview still needs a controlled page, so `startBin` refuses there'
user_story: As a host embedding the SDK on a large site with the SW at `/rifty/`, I want `startBin` preview to work on my pages, but today it throws `NotImplementedError('sandbox.preview.service-worker-scope')`
sources: [https://github.com/rifty-labs/rifty/issues/914, https://github.com/rifty-labs/rifty/pull/973, docs/adr/runtime-js/0539-serve-no-coi-child-filesystem-calls-through-service-worker.md]
code: [packages/rifty/src/sandbox-service-worker.ts, packages/rifty/src/sandbox.ts, packages/service-worker/src/preview-bridge.ts, packages/service-worker/src/owner-binding-window.ts, packages/service-worker/src/owner-resolver.ts, packages/service-worker/src/sync-fs-bridge.ts]
---

## Context

Finding (PR #973). Unless `serviceWorkerScope` holds both the page and `/preview/`:

- `startBin` throws `NotImplementedError('sandbox.preview.service-worker-scope')`
  (`previewRefusal`, `sandbox-service-worker.ts`); capability report row
  `toolchain.dev-hmr` is `throwing` with that feature.
- Why it cannot work today: the SDK preview URL is fixed `/preview/<port>/`
  (`PREVIEW_BASE`), outside a narrow scope: its iframe navigation is matched
  by its own URL, not served by the page's controller; READY/GOODBYE go to
  `navigator.serviceWorker.controller` (`preview-bridge.ts` `postHandshake`),
  null on an uncontrolled page, so READY is never sent; window owner lookups
  pass `includeUncontrolled: false` (`owner-binding-window.ts`,
  `preview-bridge.ts`; `owner-resolver.ts` only in its fallback after
  `clients.get(clientId)`).
- Children already work there: the sync-fs bridge talks to
  `registration.active`; `clients.get(id)` reaches the uncontrolled window
  (probe in the ADR-0539 amendment).

## Question

Which preview URL base and owner-authentication rule keep the existing
anti-hijack guarantees (owner-binding-window) when the owner window is not
controlled? Not probed.
