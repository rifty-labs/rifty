---
area: npm-client
status: draft
title: lightningcss replaced by lightningcss-wasm in package.json fails with EBROKENLOCK
created: 2026-12-23
why: rifty's lock entry for the twin's embedded `napi-wasm` has no `resolved`; when package.json then asks for `lightningcss-wasm` by name, the entry is replayed as an ordinary one and refused, on every install until the lock is deleted
user_story: As a developer whose project has `lightningcss`, I want to switch package.json to `lightningcss-wasm` and run `npm install`, but today it stops with EBROKENLOCK and tells me to delete the lockfile.
sources: [PR #1045 review 2026-12-23]
code: [packages/npm-client/src/installer-sources.ts, packages/npm-client/src/installer-walk.ts]
---

## Context

Live registry, no-COI, one project, `npm install` after each package.json:

```text
{"lightningcss":"1.32.0"}       ok, twice
{"lightningcss-wasm":"1.32.0"}  EBROKENLOCK: lockfile entry for 'napi-wasm' at
                                'node_modules/lightningcss-wasm/node_modules/napi-wasm'
                                is malformed (missing resolved)
{"lightningcss-wasm":"1.32.0"}  the same again; in an empty project: ok, twice
```

The entry is `{"version":"1.1.3","inBundle":true}`. Older than PR #1045. Related: `twin-lock-entry-without-bin`
(the same reuse of a substitute's entry, another lost field).
