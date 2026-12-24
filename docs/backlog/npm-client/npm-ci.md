---
area: npm-client
status: draft
title: "`npm ci` is refused by name"
created: 2026-12-24
why: `npm ci` is what a project's CI script and its README say; rifty's npm has `install` alone
user_story: As a developer following a project's README, I want `npm ci` to install its lock, but today it is refused with a hint at `npm install`
sources: [docs/adr/distribution/0650-rifty-npm-first-the-original-npm-answers-the-rest.md]
code: [packages/workbench/src/glue/npm-route.ts]
---

## Context

npm 11.21.3: `ci` removes `node_modules`, installs exactly the lock, refuses one that does not match
package.json (`EUSAGE`), runs the install scripts of packages and of the project, and never writes
package.json or the lock. rifty refuses it, as `docs/public/compat/package-tooling.md` says.

## Next

After the lock is npm's own (`placement-follows-package-json-order`): a lock rifty wrote must pass the
check `ci` makes. Acceptance: `ci` and `ci --ignore-scripts` back in the case `order`, and
`ci --ignore-scripts=false` in `setting`, of `tests/browser-unit/fixtures/npm-fallback/scripts.ts`.
