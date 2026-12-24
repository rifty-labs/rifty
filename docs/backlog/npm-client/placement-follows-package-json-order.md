---
area: npm-client
status: draft
title: Which version gets the root of node_modules follows the order in package.json, npm's does not
created: 2026-12-24
why: `npm install <pkg>` now sorts package.json as npm does, and the new order moves copies in rifty's tree while npm's stays the same
user_story: As a developer comparing rifty's node_modules with npm's, I want the same copy at the root, but today it depends on the order of my dependencies
sources: [PR #1087, ADR-0042, ADR-0303]
code: [packages/npm-client/src/installer-walk.ts]
---

## Context

`npm-sequences` over 57 projects, 2026-12-24: with sorted sections three place copies elsewhere than
`main` did over unsorted ones, and further from npm. Same packages, versions and commands at every step.

| Project | What moves | Copies, main → here |
|---|---|---|
| Vite, React, `@mui/material` | the root `react-is` and `@babel/runtime` | 153 → 153 |
| Nest with `@nestjs/cli@11` | `ajv@8` leaves the root for nested copies | 344 → 348 |
| rollup plugins, `rollup@4.40.0` | `@types/estree` | 26 → 22 |

A project whose package.json npm saved is already sorted and gets this tree on `main` too. Code that
imports a package it does not declare sees the difference. ADR-0042 places first come, first served in request order.

The order also decides whether a nested copy gets its version. `a@1.0.0` (needs `b@1.1.0`, `leaf@1.1.0`),
`z@1.0.0` (needs `b@1.0.0`, `leaf@1.0.0`), `b@1.0.0` (needs `leaf@1.1.0`), no lock, `a` before `z`:
`z/node_modules` holds `b@1.0.0` and `leaf@1.0.0`, and that `b` loads `leaf@1.0.0`, **silently**. npm gives
`b` its own `leaf`; so does rifty with `z` first, or over npm's lock. Seen in Nest 11 without a lock:
`express/node_modules/type-is@2.1.0` loads `content-type@1.0.5`. Older than the sorting.

The lock file differs from npm's in two more ways over the same tree: the order of its entries, and no
`hasInstallScript` on the entry of a project with install scripts of its own.

## Next

npm's placement: the order in which Arborist visits and hoists, not the file's. Judge with
`tests/integration/npm-sequences.opt-in.test.ts` and a red row of the `a`, `z`, `b` tree.
