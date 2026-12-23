---
area: npm-client
status: draft
title: A lock entry of a bundled dependency is refused with EBROKENLOCK
created: 2026-12-23
why: npm writes a bundled dependency as `{"version", "inBundle": true}` without `resolved`; rifty replays it as an ordinary entry, so a valid lock npm wrote stops the install
user_story: As a developer opening a project whose package-lock.json npm wrote and which has a package with bundled dependencies, I want `npm install` to work, but today it stops with EBROKENLOCK and tells me to delete the lockfile.
sources: [PR #1045 review 2026-12-23]
code: [packages/npm-client/src/installer-sources.ts, packages/npm-client/src/installer-walk.ts]
---

## Context

Live registry, npm 11.21.3, `lightningcss-wasm@1.32.0` (bundles `napi-wasm`):

| lock | install in rifty |
|---|---|
| none | ok, also the second time: rifty's own entry for `napi-wasm` has `resolved` |
| npm's for the same package.json | `EBROKENLOCK: lockfile entry for 'napi-wasm' at 'node_modules/lightningcss-wasm/node_modules/napi-wasm' is malformed (missing resolved)` |
| rifty's for `lightningcss@1.32.0` (substitute), then package.json asks for `lightningcss-wasm` | the same, on every install until the lock is deleted |

Older than PR #1045. One package measured; the refusal does not depend on its name.
