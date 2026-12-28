---
area: runtime-js
status: draft
title: "On browser hosts the clone of a `DOMException` has no `stack`, and the class's own texts are Chromium's"
created: 2026-12-28
why: "an error sent through `structuredClone` or a port arrives without the place it was made at"
sources: [https://github.com/rifty-labs/rifty/pull/1920, docs/public/compat/process.md]
code: [packages/runtime-js/src/internal/dom-exception.ts, tests/browser-unit/fixtures/dom-exception-programs.ts]
---

## Context

Browser hosts keep Chromium's class and give each its `stack` and Node's `{ name, cause }`
(`internal/dom-exception.ts`). Measured
2026-12-28, Chromium 148 against Node v24.16.0, node-file row `dom-exception-left`:

- `structuredClone(e).stack`: Node keeps it; Chromium drops it, its own exceptions' too;
- `DOMException('m')` without `new`, `new DOMException(Symbol())`, `new DOMException('m', Symbol())`: a
  `TypeError` in both, Chromium's text;
- `inspect(DOMException)`: `[Function: DOMException]`, Node `[class DOMException]`;
- `QuotaExceededError` (`crypto.getRandomValues(new Uint8Array(70000))`) is a class of its own in Chromium;
- row `dom-exception-of-a-message`: `port.postMessage(() => {})` of a `MessageChannel`: Chromium's `Failed to execute 'postMessage' on
  'MessagePort': ` stands before Node's text.

## Challenge

challenge: 2026-12-28 — finding capture; no premise critic (README §Challenge)
