---
area: net
status: draft
title: A blob Worker whose program declares a top-level function named as a global the WebSocket bridge takes loses the bridge
created: 2026-12-31
why: in a classic Worker from a `blob:`, a top-level `function URL() {}` replaces the global's `URL` before rifty's bridge runs; the bridge takes the program's and the socket goes to the site, not the project
user_story: As a developer of a page whose Worker declares such a function at its top and opens a WebSocket, I want it to connect in the preview as on localhost, but today it does not, with only a line in the console
epic: fault-honest-sw-preview
sources: [packages/net/src/ws/browser-client-script.ts, tests/browser-unit/preview-shadowed-globals.spec.ts, tests/fixtures/preview-shadowed/page.html, tools/compat-matrix-generator/http-inventory.js]
code: [packages/net/src/ws/browser-client-script.ts]
---

## Context

Compat ⚠️ row "WebSocket of a page in the preview" (`http-inventory.js`) names it. Related, other
trigger: `preview-ws-in-a-worker-by-address.md`.

C09 (PR of `t3/fix-c09-worker-ws-bridge-shadowed-globals`): `install` takes the globals it uses as
properties of the global object (`var { URL, … } = this`, 31 names), and the text put before a classic
Worker's program names no binding: the program's top-level `let`/`const`/`class` are none of the global
object's. A top-level function is: instantiating the script writes it over the property before the
first line of rifty's prefix, which is in the same script.

Measured, Chromium (Playwright 1.60), a page of a real Node server beside the same page in the preview,
classic Worker, program `function URL() {}` then `new WebSocket('ws://<page host>/echo')`: without
rifty `hi` (the echo); in the preview `nothing` within 5 s (the C09 evidence, a case run once, not in
the repo test). With C09 the bridge says `[rifty] WebSocket: sockets may miss the project: the program
has its own URL` in the console at install, before the program runs; the repo test checks that line
only.

Reasoned from the code, not measured:
- a classic `SharedWorker` is the same (same prefix);
- a module Worker is not affected (its declarations are the module's) and a page is not (its bridge
  runs before its scripts);
- a `function importScripts` with a top-level `var`/`function __proto__` gets no bridge and no word
  (the prefix takes the prototype's `importScripts` through `this.__proto__.__proto__`; each alone
  measured `hi` as without rifty);
- a `function console` with any other such function: `console.error` is not there, `install` throws in
  the prefix's `try`: no bridge, no word.

Tried and measured further from the browser: the program as a second script (`importScripts(copy)`)
after the bridge. Its `SyntaxError` reads `Failed to execute 'importScripts' on 'WorkerGlobalScope': let
is disallowed as a lexically bound name` (browser: without the prefix; `preview-sockets.spec.ts` compares
it), its stack has the loader's frame, and `onerror`'s `filename` is not `location.href`.

## Question

In one classic script, is there a source of the browser's values that a program's hoisted functions
replace, or a load before the program's script that keeps its error texts, stack and filename as the
browser gives them? None found in C09.
