---
area: net
status: draft
title: node:sqlite remaining open options and double-quoted string literals
created: 2026-06-08
why: In-memory options remain incomplete and double-quoted strings are accepted by default
user_story: As a developer running SQLite migrations, I want SQL and open options to behave as in Node, but double-quoted string literals can succeed where Node rejects them.
sources: [ADR-0065, ADR-0615]
---
## Context

COI Workbench files honor `readOnly` and `timeout`. A read-only open requires an
existing file. SQLite returns code 14 for a missing file and 8 on write.
String and Buffer paths, file URLs and `file:` URIs use the same store.
URI `vfs=unix` names the guest filesystem. Node's other VFS names fail with
`no such vfs`.
See `packages/workbench/src/glue/sqlite-files.test.ts` for the live Node comparison.

The private `:memory:` path and hosts without the file binding still ignore
`readOnly` and `timeout`. All hosts still ignore `allowExtension` and
`enableDoubleQuotedStringLiterals`. The sql.js build leaves double-quoted
string literals enabled. Node defaults to disabled. For example,
`INSERT INTO t VALUES ("x",1)` may silently insert a string where Node throws.
Use single quotes for string literals.
