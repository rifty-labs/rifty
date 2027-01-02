---
area: runtime-js
status: draft
title: Leftovers of the files read on first use — a wasm that runs but lacks an export is kept, a query in the directory URL, service worker, Express's hanging reply
created: 2026-12-23
why: embedder mistakes or realms where `zlib.wasm` / `node-crypto.wasm` answer worse than they could; none meets a host that copies one complete build
sources: [docs/adr/runtime-js/0640-files-a-program-s-first-use-reads-one-reader-one-place-one-override.md]
code: [packages/runtime-js/src/internal/asset-file.ts, packages/runtime-js/src/zlib-engine/from-file.ts]
---

## Context

Review of PR #1089, 2026-12-23, Chromium 148:

- A `zlib.wasm` that compiles, has `_initialize` and `zlibVersion` but no `deflateInit2_` (one byte of
  the export's name changed) is kept until the page reloads: `x.deflateInit2_ is not a function`, no
  file name, no second read. A cut file, another wasm, an HTML page are named and read again.
- `__RIFTY_ASSETS_URL = '/assets/?rev=1'` asks for `/assets/?rev=1/zlib.wasm`; README asks for the
  absolute URL of a directory.
- `createModuleLoader` in a service worker: `node:zlib` compressed while the engine was inline, now
  it throws by name: a service worker has no synchronous request (`node:crypto` never worked there).
  rifty's own service worker runs no guest code.
- Express with `compression` and no file: the call throws inside the reply (ADR-0640 §3), the terminal
  names the file, the client that asked for gzip waits for ever; `identity` answers.
- The loader in a document: a first call in `pagehide`, or under `Permissions-Policy: sync-xhr=()`,
  throws by name (README); it ran while the engine was inline. The reason in the text, "no answer
  (offline, …)", does not name these two.
- The text always advises `__RIFTY_ASSETS_URL` "in the worker": wrong for a document, useless in a
  service worker. No test holds the service worker's refusal.
- A program that replaces `Object.defineProperty` or `Array.prototype[Symbol.iterator]` with one that throws, before
  the first use: `node:crypto` (scrypt, sha3), `node:domain`, `SourceMap` and `node-assert.js` (#1736) throw
  "could not load …"; Node works (measured 2026-12-27, Node 24.16.0). A replacement that calls the original
  (zone.js) loads all four and answers as Node, measured the same day. Declared, not chased (user, 2026-12-21).
  Two causes in the generators: esbuild's export helpers (`globalName`) call both as the file runs, gone where the
  entry sets `module.exports` itself (`generate-host-script.mjs`: zlib, Brotli, `fs.cp`, vm, module hooks); and
  `keepNames`' `__name` reads `Object.defineProperty` from the realm or from `host.Object`, the live constructor.
- One generated script served under another's name (`fs-cp.js` as `node-comparisons.js`) sets its own export and is kept
  until the page reloads: `… is not a function`, no file name. A page, a cut file, a foreign script are named and read again.
- Another valid CommonJS file served as `fs-cp.js` or `module-hooks.js` (F02, from the audit of 2026-12-29; reproduced
  on main `378cd93797`, `F02/` of the fixes-3 evidence, real `MemoryFsSync` and `loadAsset`, only the served bytes
  replaced): `ms@2.1.3`'s `index.js` as `fs-cp.js` → `cpSync` returns `undefined`, `promises.cp` resolves, `cp` calls back
  `null`, nothing is copied; with its own file served again, the same (the function kept). As `module-hooks.js` (`ms`, or
  `fs-cp.js`) → `registerHooks` throws the other file's error, with no file name, also after its own file is back, until the
  Worker starts again. HTML or `module-hooks.js` as `fs-cp.js` is named and read again. By reading, every JS asset
  `loadScript` reads (14 names with these two: `node-glob.js`, `vm-engine.js`, `node-assert.js`, …) takes any file that sets
  `module.exports`.
- A Vite 5 build needs `build.target: 'es2022'` too (before #1089 as well); README names only the
  dev server's option.

## Question

Does an embedder meet any of them? A service worker needs the bytes given to it before the first call.

## Challenge

challenge: 2026-12-23 — finding capture; no premise critic (README §Challenge)
