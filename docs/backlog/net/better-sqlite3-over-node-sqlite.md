---
area: net
status: draft
title: better-sqlite3 runs over rifty's node:sqlite
created: 2026-12-29
why: "`better-sqlite3` has native builds only: 5 of 111 surveyed projects have it in their lock (1 names it itself), all of them servers; 11 ends `npm install`, 13 installs and `require` throws"
user_story: As a developer whose server keeps its data in better-sqlite3, I want it to open my database in rifty, but today `npm install` tells me it will not run and to use node:sqlite
sources: [docs/public/compat/incompatible-packages.md, docs/public/compat/process.md, docs/backlog/net/sqlite-registration-path.md]
code: [packages/npm-client/src/install-packages.ts]
---

## Context

Chromium, live registry, 2026-12-29, `45d03b35bc`:

- 11.10.0, COI and no-COI: `prebuild-install` cannot reach GitHub, `node-gyp: not found`, `npm install` exits 127.
- 13.2.0: installs; `new Database(':memory:')` throws `Cannot find module …/build/Release/better_sqlite3.node`.
- Projects pin 12, which was not run.
- `@sqlite.org/sqlite-wasm` 3.55.0-build1 loads with COI; it has other authors and another API.

`npm install` now names it, and with COI points to `node:sqlite`. Without COI there is no `node:sqlite` either
(`net/sqlite-registration-path`).

## Question

Does rifty write better-sqlite3's API over its own `node:sqlite`? It would be rifty's layer under another package's name,
not a WebAssembly build of the same authors, unlike the substitutes so far. Not now (manager, 2026-12-29).
