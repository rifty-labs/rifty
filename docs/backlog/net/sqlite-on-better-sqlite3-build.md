---
area: net
status: draft
title: "node:sqlite over the SQLite of better-sqlite3's build"
created: 2026-12-29
why: "sql.js keeps INTEGER as a JS number, names no column's table or type and tells primary error codes alone; the wasm of ADR-0743 has all three"
user_story: As a developer using `node:sqlite`, I want `setReadBigInts(true)`, `columns()` and `errcode === 2067` as in Node, but today the first two refuse and the last is 19
sources: [ADR-0615, ADR-0743]
code: [packages/net/src/sqlite/engine.ts]
---

## Context

Closes `sqlite-bigint-reads`, `sqlite-column-metadata` and `sqlite-extended-error-codes`, and leaves one SQLite in
place of two. Node's `node:sqlite` has other compile options and API than better-sqlite3: the C API is shared, not
the addon.

## Next

- Which exports `StatementSync` and `DatabaseSync` need of that wasm, and what it costs a program that uses
  `node:sqlite` alone.
