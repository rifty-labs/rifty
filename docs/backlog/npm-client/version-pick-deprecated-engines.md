---
area: npm-client
status: draft
title: A range picks a deprecated version or one `engines` refuses where npm picks another
created: 2026-12-23
why: npm-pick-manifest prefers, inside a range, versions that are neither deprecated nor refused by `engines`; rifty takes `latest` when the range admits it, else the highest version, so a withdrawn release can be installed
user_story: As a developer whose dependency published a broken 1.1.0 and deprecated it, I want `^1` to install 1.0.0 as npm does, but today rifty installs 1.1.0
sources: [PR #1045 review 2026-12-23, ADR-0633]
code: [packages/npm-client/src/installer-sources.ts, packages/npm-client/src/semver.ts]
---

## Context

Versions 1.0.0 and 1.1.0, range `^1`: with 1.1.0 deprecated, or with `engines.node` `>=99`,
npm-pick-manifest of npm 11.21.3 picks 1.0.0 and rifty 1.1.0. A deprecated `latest` inside the range
loses the same way. Order in npm: not deprecated and engine ok, engine ok, not deprecated, semver.

Reach on 2026-12-23: 676 dependency edges of `tests/registry-locks` against the live registry gave no
such difference (four came from `latest`, fixed in the PR). A wider sample of 4338 edges gave four, all by a
deprecated version: `workbox-webpack-plugin@^6.4.1` (older CRA projects), `image-size@~0.5.0`, `pug@0`,
`pug@^0.x`.

Same function, `*` with no published `latest`: over 1.0.0, 1.1.0 and 2.0.0-rc.1 npm picks 1.1.0, rifty 2.0.0-rc.1;
over prereleases alone npm fails with `ETARGET`, rifty installs. Not seen on the public registry.
