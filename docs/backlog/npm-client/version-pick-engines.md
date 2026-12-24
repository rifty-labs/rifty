---
area: npm-client
status: draft
title: A range picks a version `engines` refuses where npm picks another
created: 2026-12-23
why: npm-pick-manifest prefers, inside a range, versions whose `engines.node` admits the running Node; rifty does not read `engines`
user_story: As a developer whose dependency published a release for a newer Node, I want its range to install the last one that runs here as npm does, but today rifty installs the newest
sources: [PR #1045 review 2026-12-23, ADR-0633, ADR-0345]
code: [packages/npm-client/src/registry.ts]
---

## Context

Versions 1.0.0 and 1.1.0, range `^1`, 1.1.0 with `engines.node` `>=99`: npm-pick-manifest of
npm 11.21.3 picks 1.0.0, rifty 1.1.0. Order in npm: not deprecated and engine ok, engine ok, not
deprecated, semver. `deprecated` is followed since 2026-12-23 (`pickPackumentVersion`).

Reach, 2897 dependency edges (1603 names: `tests/registry-locks`, CRA, Next, Nest, jest and other
locks) against the live registry on 2026-12-23:

- as Node 24.16.0: none, rifty picks what npm picks;
- as Node 24.0.0, which rifty's `process.version` claimed until 2026-12-23: seven. `jsdom@*` 29.1.1 instead of
  31.3.0, `@babel/core@^7.0.0 || ^8.0.0-0` 8.0.0-rc.4 instead of 8.1.9.

## Question

Is `engines` in `pickPackumentVersion` worth it now? npm reads `process.version`, which is v24.16.0
(ADR-0345 correction 2026-12-23): on the edges above rifty and npm pick the same.
