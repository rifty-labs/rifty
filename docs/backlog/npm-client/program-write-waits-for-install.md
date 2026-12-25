---
area: npm-client
status: draft
title: "COI: a program that writes to package.json or node_modules while an install runs goes on, as on Node"
created: 2026-12-24
why: such a write waits for the end of the install, and the wait is a sync call, so the program's timers, output and answers stand still with it; npm on Node holds nobody
user_story: As a developer who runs `npm install` beside a dev server that keeps its cache in `node_modules/.vite`, I want the server to go on answering, but today it stops at its first cache write until the install ends
sources: [https://github.com/rifty-labs/rifty/pull/1535, docs/adr/npm-client/0309-one-package-tree-authority-for-install-tree-lifecycle.md]
code: [packages/workbench/src/workers/install-window.ts, packages/workbench/src/glue/package-mutation-executor.ts]
---

## Context

- Every other write passes a running install (#1535). These wait: the install owns `package.json`, the lock and
  `node_modules` of its directory from start to end.
- They passed during the download in #1535's first version; its review found data lost three ways (ADR-0309,
  Corrections): `npm ci` removed the file written, a new lock got the old tree, a rollback edited another project.
- A program that reads `package.json` during `npm install <name>` and writes it back waits with the text it read:
  what npm added to the file in between is gone. As before #1535.
- Without COI writes do not wait. Whether `npm ci` removes them there is not checked.

## Question

Which writes may pass, and when? npm 11.21.3's `ci` clears `node_modules` before the download, so a file written
during it stays; rifty clears it after (ADR-0635: a failed install leaves the old tree).
