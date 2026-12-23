---
area: net
status: draft
title: node:sqlite StatementSync.columns() column metadata
created: 2026-06-08
why: sql.js compiled without SQLITE_ENABLE_COLUMN_METADATA; faithful shape unavailable — needs custom WASM rebuild
user_story: As a dev introspecting a `node:sqlite` query, I want `StatementSync.columns()` to give me each column's `{column, database, name, table, type}`, but today only `name` is there: reading another field throws `NotImplementedError`, since prebuilt sql.js lacks `SQLITE_ENABLE_COLUMN_METADATA`.
sources: [ADR-0065]
---
## Context
`StatementSync.columns()` is ⚠️ — one record per column with its real `name`; `column`, `database`, `table` and `type` are getters that throw `NotImplementedError('sqlite.StatementSync.columns.<field>')`. Node returns `{column, database, name, table, type}` per column, which needs SQLite's `SQLITE_ENABLE_COLUMN_METADATA` build (`sqlite3_column_table_name`/`_database_name`/`_origin_name`/`_decltype`). The prebuilt sql.js WASM exposes only `sqlite3_column_name`, so the other fields have no source.

## Options / Next
Closing requires a custom sql.js WASM rebuild compiled with `SQLITE_ENABLE_COLUMN_METADATA`. Next (gated): only when a consumer needs a field other than `name`.

## Reversibility
IRREVERSIBLE when pursued (custom WASM rebuild). Parked behind a verified-need gate; loud-throw is the recorded scope.
