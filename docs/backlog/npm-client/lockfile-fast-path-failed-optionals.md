---
area: npm-client
status: draft
title: Failed root optionalDependency permanently defeats the lockfile fast path
created: 2026-06-12
why: lockfile-write drops failed optionals, but the next install's coverage check requires every top-level request (optionals included) to be pinned — one failed optional forces a full registry re-resolve on EVERY subsequent install
user_story: As a developer re-running `npm install` after a root optionalDependency failed (native-unsupported / lifecycle-reject), I want the lockfile fast path to skip re-resolving the whole tree, but currently `lockfileCovers` returns null forever because the dropped optional is never pinned — full registry re-resolve every install.
sources: [PR #21 review]
code: [packages/npm-client/src/installer.ts]
---

## Context

`chooseSource` merges `effectiveOptionalDependencies` into the coverage request; a root optional
that failed (native-unsupported, lifecycle-reject) is absent from the lockfile, so
`lockfileCovers` returns null forever — silent O(tree) registry work per install. npm's
semantics: optionals are retried per install but a lockfile still fast-paths the rest.

Nested variant (2026-12-06, ADR-0586 preset locks): rifty's lock of nodemon 3.1.14 lists
`fsevents: "~2.3.2"` under `node_modules/chokidar` `optionalDependencies` but has no
`node_modules/fsevents` entry (`tests/e2e/fixtures/preset-locks/hono-api/package-lock.json`,
written by `preset-locks:write`); npm 11.17.0's lock of the same tree records it. Replaying
the rifty lock prints a non-fatal `optional dependency fsevents@~2.3.2 of chokidar could not
be installed: EBROKENLOCK: lockfile coverage gap` (agent repro in Node, output not kept); the
install succeeds with 0 packument requests. Open: whether the nested case also defeats the
fast path or only warns.

User-visible since `--ignore-scripts` (2026-12-23, review of PR #1016): `npm install` skips a
dependency's optional package that has an install script and names the flag; `npm install
--ignore-scripts` over that lock still does not add it, because the lock does not record it.

rifty's own fresh lock has no platform packages either: real `npm ci` accepts the lock of
`lightningcss@1.32.0` and `require('lightningcss')` then throws `MODULE_NOT_FOUND` on Node 24.16.0.
An upgrade drops the old ones from npm's lock and records no new ones: `rollup` 4.30.0 → 4.40.0,
`@biomejs/biome` 2.0.0 → 2.1.0, then real `npm ci`: `EUSAGE Missing: @rollup/rollup-…` (PR #1016, round 3).

## Options or Next

- Coverage check on required deps only; optionals resolve via lockfile when pinned, else a
  per-install registry attempt (mixed-source walk — needs care with override divergence).
- Or record failed optionals in the lockfile (npm stores them with `optional: true`).

## Reversibility

REVERSIBLE — install-path heuristic; lockfile shape change would need more care.
