# ADR 0633: npm ranges are node-semver's and a shared command follows npm's reify

Status: Accepted
Date: 2026-12

> TL;DR: npm-client reads versions and ranges with npm's own `semver`, and links
> a command several packages claim the way npm 11 does instead of refusing the
> install. Replaces the collision clauses of ADR-0361/0364/0343 and the
> range-matcher divergence of ADR-0451.

## Context

Two refusals stopped ordinary installs. `d3-array` asks for `internmap@1 - 2`;
the hand-written matcher read no hyphen range (49 of 118 corpus ranges differed
from npm's). `jest` and `jest-cli` both claim `jest`, and ADR-0361 threw
`npm-client.bin-collision-reify` for that, and for any install that removed or
replaced the owner of a launcher.

Oracle: npm 11.21.3 / Node 24.16.0,
`tests/integration/npm-launchers.parity.test.ts`; earlier probe
`docs/backlog/npm-client/reference/npm-11-bin-collision-probe.md`.

## Decision

- `semver.ts` wraps `semver` 7.8.4 (runtime-js and workbench pin the same), always
  `loose`, as npm does. No range, `*` and `latest` still admit every version.
- One launcher, several claimants, per `node_modules`: a package this install
  adds or changes takes it; else the package whose launcher is on disk keeps it;
  ties and clean trees go to the first path in English locale order.
  Changed = other version or integrity than the prior lock, or no directory.
- A launcher the prior lock names and no installed package claims is deleted.
- Divergence: when one of two claimants goes, npm also drops the launcher and
  links the unchanged survivor on its next install; rifty links it at once.

Candidates:

- Keep the refusal until npm's whole reify is modelled (ADR-0361) — killed: the
  rule above gives npm's launcher in every measured history but the declared one.
- Path order alone — killed: npm gives the command to the package installed last.
- Extend the hand-written matcher — killed: a second node-semver to keep in step.
  ADR-0451 rejected the dependency for one predicate; now it replaces two files.

## Consequences

- (+) `jest`, `d3` and updates or removals of packages with commands install.
- (−) npm-client's semver code grows 4.6 → 19.0 KB min (1.8 → 6.1 KB gzip). Without
  COI a programmatic install and a saved open now fetch it; boot does not.
- A removed package's directory still stays on disk:
  `backlog/npm-client/stale-package-dir-on-version-change`.
