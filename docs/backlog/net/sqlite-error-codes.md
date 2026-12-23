---
area: net
status: draft
title: "node:sqlite errors carry no `code`, `errcode`, `errstr`"
created: 2026-12-23
why: sql.js throws a plain `Error` with SQLite's message; Node's has `code: 'ERR_SQLITE_ERROR'`, `errcode` and `errstr`, which programs branch on (a UNIQUE conflict is `errcode` 2067)
user_story: As a developer catching a constraint error from `node:sqlite`, I want `e.code` and `e.errcode`, but today both are `undefined`.
sources: [ADR-0065, PR #1042 review]
code: [packages/net/src/sqlite/custom-functions.ts, packages/net/src/sqlite/database-sync.ts, packages/net/src/sqlite/file-vfs.ts]
---

## Context

`new DatabaseSync(':memory:').exec('SELECT nope')`: Node v24.16.0 `ERR_SQLITE_ERROR`, `errcode` 1; rifty
the same message, no fields. Only the WAL refusal of `file-vfs.ts` sets a code. Every rc passes sql.js's
`Database#handleError(rc)`, which `CustomFunctions` already wraps per connection.

## Next

One wrapper on every connection that adds the three fields (`sqlite3_extended_errcode` is exported or
not: not probed). RED first: a parity case over a syntax error, a UNIQUE conflict and a function's error.
