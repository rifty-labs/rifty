---
area: npm-client
status: draft
title: A package placed at the root gets a dependency its parent's folder shadows
created: 2026-12-23
why: npm install of a Nest 11 project writes a tree and a lock that rifty's own npm ci refuses
user_story: As a developer of a Nest 11 project, I want npm ci to install the lock npm install wrote, but today it stops with EUSAGE on content-type.
sources: [PR #1016 review round 2]
code: [packages/npm-client/src/installer-walk.ts]
---

## Context

`choosePlacement`: a package whose version equals the root copy counts as placed at the root, even
when a folder nearer to the parent holds another version. Live registry, 2026-12-23,
`@nestjs/{common,core,platform-express}@^11`: `express/node_modules/content-type` is 1.0.5, and
`express/node_modules/type-is@2.1.0` (needs `^2.0.0`) finds that one instead of the root 2.1.0. npm
11.21.3 nests `content-type@2.1.0` under `type-is`. `npm ci`: `Invalid: lock file's
content-type@1.0.5 does not satisfy content-type@^2.0.0`.

Smallest graph: `tis@1`→`ct@^1`, `tis@2`→`ct@^2`, `exp@1`→`tis@^2`,`ct@^1`; project `ct@^2`,
`tis@^1`, `exp@1.0.0`: npm has `exp/node_modules/tis/node_modules/ct@2.0.0`.

## Acceptance

- The smallest graph gives npm's tree; `npm ci` takes the lock of the Nest project.
- Then drop the Nest words from the `npm ci` row of `docs/public/compat/package-tooling.md`.
