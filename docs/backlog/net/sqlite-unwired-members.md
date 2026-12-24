---
area: net
status: draft
title: node:sqlite unwired DatabaseSync/StatementSync members
created: 2026-06-08
why: Members off the opencode boot/query path are unimplemented (loud NotImplementedError)
user_story: As a developer using `node:sqlite`, I want `createSession()`, `serialize()`, `loadExtension()`, a window `aggregate` or `StatementSync.expandedSQL`/`sourceSQL`, but today they throw `NotImplementedError` or are absent.
sources: [ADR-0065 D4]
code: [packages/net/src/sqlite/database-sync.ts, packages/net/src/sqlite/custom-functions.ts, packages/net/src/sqlite/statement-sync.ts]
---
## Context
`function`, `aggregate` and `location` work. Present and throwing by name: `createSession`, `applyChangeset`, `enableLoadExtension`, `loadExtension`, `enableDefensive`, `createTagStore`, `serialize`, `deserialize`, `setAuthorizer`, `StatementSync#setAllowUnknownNamedParameters`, and `aggregate` with `inverse` (the WASM exports no `sqlite3_create_window_function`). Absent: `StatementSync#expandedSQL`/`sourceSQL`, `DatabaseSync#isOpen`/`isTransaction`/`limits`, the module's `StatementSync`, `Session`, `constants`, `backup`.

## Options / Next
Next (gated): wire each member when a consumer needs it, with a compat row and a parity case. `expandedSQL`, `sourceSQL`, `isOpen` and `createTagStore` need no engine change; sessions, extensions, `serialize`, `setAuthorizer` and `inverse` need exports the WASM build lacks.

## Reversibility
REVERSIBLE for members the present WASM backs. A WASM rebuild is IRREVERSIBLE.
