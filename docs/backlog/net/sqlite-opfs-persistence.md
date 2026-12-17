---
area: net
status: draft
title: node:sqlite guest files outside the COI Workbench
created: 2026-06-08
why: The no-COI SDK still gives each connection a private memory database for a path
user_story: As a developer opening `new DatabaseSync('./app.db')` in the SDK, I want other connections, commands and reloads to see my rows, but the path is ignored.
sources: [ADR-0615]
code: [packages/net/src/sqlite/engine.ts, packages/workbench/src/glue/sqlite-files.ts]
---
## Remaining hosts

COI Workbench routes pages through guest fs and locks through the owner (ADR-0615).
The no-COI SDK needs the same binding for owner and child commands. Verify the
owner's cross-file persistence order by killing it after each drained operation
and reopening. Require integrity and exactly the old or new rows. If the direct
owner cannot preserve rollback order, refuse that open explicitly.

## Acceptance

Compare with live Node. The file exists after a write and after close. A second
connection and a reopened connection see the rows. Repeat in Workers, a new
command and after reload. Hold a writer lock, kill it after page spill, recover.
Original pnpm 11.5.2 must share its store index across Workers and fetch zero
Express tarballs on repeat and frozen installs. Keep WAL inputs a loud refusal
until shared-memory coordination exists.
