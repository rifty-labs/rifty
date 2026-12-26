---
area: runtime-js
status: draft
title: The browser floor page stops at vite build, its page has no Service Worker for esbuild's child
created: 2026-09-28
why: the only no-COI SDK proof on Chromium 108 (and Firefox, WebKit floors) ends before the build, the flush and the reload it exists to check
sources: [docs/backlog/runtime-js/reference/chromium108-sdk-wasm-import.json, docs/backlog/runtime-js/reference/chromium108-sdk-wasm-import-canonical.json, ADR-0469, ADR-0477, docs/adr/runtime-js/0687-the-commonjs-lexer-is-cjs-module-lexer-s-js-text-held-to-its-wasm.md]
code: [apps/playground/browser-support.js, tools/floor-lane/run.mjs, packages/runtime-js/src/ipc/no-coi-child-transport.ts]
---

## Context

Until 2026-12-26 this page failed on Chromium 108 at `sdk-import`: the CommonJS lexer's `initSync` compiled 22 KB of
wasm on the main thread, which 108 refuses over 4 KB (native `RangeError`, both JSON artifacts, 2026-09-27). The lexer is
JS since ADR-0687 and the step is gone.

Run 2026-12-26, linux x64, on `d8d5b785f` with that change, no-COI dev host (`pnpm --filter @riftydev/playground dev:no-coi`):

```sh
node tools/floor-lane/run.mjs --engine chromium --url http://localhost:5981/browser-support.html --output floor108.json
node tools/floor-lane/run.mjs --engine chromium --current --url http://localhost:5981/browser-support.html --output current.json
```

| step | Chromium 108.0.5359.29 | Chromium 148.0.7778.96 |
|---|---|---|
| support, boot (OPFS), abort-signal facts, seed, install | pass | pass |
| build | fail, `Vite build exit 1` | the same |

The build's stderr, read on 148, the same with the wasm lexer put back:
`NotImplementedError: Not implemented: child_process.spawn.service-worker (no-COI Node children require a rifty Service
Worker that intercepts the child Worker)`. Vite loads its config through esbuild, a child process; the page asks for
`skipServiceWorker: true`. On 108 the stderr was not read: that the cause is the same is likely, not shown.

The page's report drops the program's output, so the reason is not in it.

## Question

Does the page register the Service Worker (the support report already probes one), or prove a build that starts no
child? Owner: agent; trigger: the next floor run (`distribution/browser-floor-unguarded-in-ci`).

## Challenge

challenge: 2026-12-26 — finding capture; no premise critic (README §Challenge)
