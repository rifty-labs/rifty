---
area: npm-client
status: draft
title: "Prisma 6 and 7: migrate, db push, db pull and db execute"
created: 2026-12-29
why: "they run Prisma's schema engine, a native program; rifty's file in its place refuses each command by name"
user_story: As a developer with a Prisma project, I want `prisma migrate dev` and `prisma db push` to make my tables, but today they end in `Not implemented: prisma.schema-engine.<command>`
blocked_by: []
sources: [docs/public/compat/incompatible-packages.md, docs/backlog/npm-client/reference/registry-package-adaptations-evidence.md]
code: [packages/runtime-js/src/builtins/node-members/prisma-engines.ts]
---

## Context

The authors build the same engine as wasm: `schema_engine_bg.wasm` (5.4 MB) is in the package `prisma` 6 and 7,
and `@prisma/schema-engine-wasm` on npm has a version for each engine commit (`@prisma/engines-version`). The CLI of
6 uses it with `engine: 'js'` and an adapter in `prisma.config.ts`; that of 7 carries the file and does not load it.

Measured in Node 24.16.0, prisma 7.10.1 (2026-12-29): a program of about 30 lines in the native engine's place
(`PRISMA_SCHEMA_ENGINE_BINARY`), with its arguments and its JSON-RPC over stdio, answers by that wasm and Prisma's own
SQLite adapter. `migrate dev`, `migrate status`, `migrate deploy` with nothing to apply, `db push` and `db pull` work.
Postgres, a second migration and `migrate reset` are not measured; `migrate reset` asks an AI agent for its user's
consent.

`migrate dev` on an empty SQLite database ends in P1014, "The underlying table for model `_prisma_migrations` does
not exist". That is Prisma's: the same in 6.19.3 by its own `engine: 'js'` over better-sqlite3 12.11.1. rifty makes no such table in silence.

## Next

- rifty's `schema-engine` file runs the wasm of the installed engine commit, with the pg adapter for Postgres.
- SQLite waits for `better-sqlite3`: Prisma's adapters for a file are native.
