---
area: runtime-js
status: draft
title: "No COI: a program that replaces `postMessage` hangs the project"
created: 2026-12-27
why: "`globalThis.postMessage = () => {}` in a program (a page environment of a test runner does it): its output is lost and `project.run()` never ends, nor does any command after it; with COI it works"
sources: ["Chromium, no-COI harness, 2026-12-27: 120 s without an end; without the line 2.4 s"]
code: [packages/workbench/src/workers/no-coi-owner-core.ts, packages/runtime-js/src/runtime-worker-boot.ts, packages/runtime-js/src/runtime-program.ts]
---

## Context

The program shares the owner's realm, and the owner answers the page through `self.postMessage`, read at each call
(eleven places in `no-coi-owner-core.ts`, one in each of the other two). Read it once, at load.
