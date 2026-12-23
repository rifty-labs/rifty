---
area: net
status: draft
title: "node:sqlite errors carry SQLite's primary code, not the extended one"
created: 2026-12-23
why: a UNIQUE conflict is `errcode` 19 in rifty and 2067 in Node, so a program that tells constraint kinds apart by number takes the wrong branch
user_story: As a developer catching a UNIQUE conflict from `node:sqlite`, I want `e.errcode === 2067`, but today it is 19, the code of every constraint.
sources: [ADR-0065, PR #1042 review]
code: [packages/net/src/sqlite/file-vfs.ts, packages/net/src/sqlite/engine.ts]
---

## Context

COI Workbench route (file VFS), 2026-12-23, `INSERT` of a duplicate into a UNIQUE column: the message, `code`
`ERR_SQLITE_ERROR` and `errstr` match Node v24.16.0; `errcode` is 19 (Node 2067). `file-vfs.ts` `fail` takes the
`rc` sql.js passes. Without a file host (the parity runner's sqlite mode, private memory databases) an error is sql.js's
plain `Error` with no `code`, `errcode` or `errstr`, which is why no parity row sees them.

## Next

The vendored WASM exports `sqlite3_errcode`, not `sqlite3_extended_errcode`: export it in
`tools/publishing/generate-sqlite-wasm.mjs`. RED first: a UNIQUE conflict in a browser-unit sqlite spec.
