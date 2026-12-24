# ADR 0633: npm ranges are node-semver's and a shared command follows npm's reify

Status: Accepted
Date: 2026-12

> TL;DR: npm-client reads versions and ranges with `semver`, npm's library, and links
> a command several packages claim the way npm 11 does instead of refusing the
> install. Replaces the collision clauses of ADR-0361/0364/0343 and the
> range-matcher divergence of ADR-0451.

## Context

Two refusals stopped ordinary installs. `d3-array` asks for `internmap@1 - 2`;
the hand-written matcher read no hyphen range (52 of 122 corpus ranges differed
from npm's). `jest` and `jest-cli` both claim `jest`, and ADR-0361 threw
`npm-client.bin-collision-reify` for that, and for any install that removed or
replaced the owner of a launcher.

Oracle: npm 11.21.3 / Node 24.16.0,
`tests/integration/npm-launchers.parity.test.ts`; earlier probe
`docs/backlog/npm-client/reference/npm-11-bin-collision-probe.md`.

## Decision

- `semver.ts` wraps `semver` 7.8.4 (runtime-js and workbench pin the same), always
  `loose`, as npm does; npm 11.21.3 bundles 7.8.6, the corpus reads the same. No
  range, `*` and `latest` admit every version already in a lock; a fresh pick
  leaves prereleases out unless `latest` is one.
- `latest` wins over a higher version when the range admits it, and a deprecated
  version loses to any other (npm-pick-manifest). Not taken over: npm's preference
  for versions `engines` admits (`backlog/npm-client/version-pick-engines`).
- One launcher, several claimants, per `node_modules`: a package this install
  adds or changes takes it; else the package whose launcher is on disk keeps it;
  ties and clean trees go to the first path in English locale order.
  Changed = other version or integrity than the prior lock, or another version (or
  none) in its directory. Both: a lock may come from another checkout, a removed
  package's directory stays on disk. A stand-in (`esbuild-wasm`,
  `@rollup/wasm-node`) nobody had asked for counts as added when somebody does: npm
  did not have it.
- A launcher the prior lock names and no installed package claims is deleted, last.
- Divergences. When a claimant goes, npm also drops the launcher and links a
  survivor on its next install, the first by path; rifty links at once, and the
  holder stays if it is among the survivors. npm counts every claimant of a deleted
  launcher, or of a deleted holder, as changed; rifty only a package whose own
  directory is gone. A launcher that the lock of this install does not name (lock
  replaced or deleted) stays. A directory a removal left behind counts as installed
  once a restored lock names it. In a tree
  real npm wrote, the link is known by the text behind it: claimants whose files are
  equal (two `typescript` versions, one under an alias) go by path order.
- rifty's lock entry for a substitution's twin (`esbuild-wasm`, `sass`) has no `bin`.
  Asked for by its own name, the twin has it read from its archive: `bin`, else
  `directories.bin`. No other package: npm reads neither when it installs.
  2026-12-24, ADR-0665: the twin's entry is npm's own, with `bin`.

Candidates:

- Keep the refusal until npm's whole reify is modelled (ADR-0361) — killed: the
  rule above gives npm's launcher in every measured history but the declared ones.
- Path order alone — killed: npm gives the command to the package installed last.
- Extend the hand-written matcher — killed: a second node-semver to keep in step.
  ADR-0451 rejected the dependency for one predicate; now it replaces two files.

## Consequences

- (+) `d3`, two packages with one command, and updates or removals of packages with
  commands install. `jest` itself still stops at a dependency's install script.
- (−) npm-client's semver code grows 4.6 → 19.0 KB min (1.8 → 6.1 KB gzip). Without
  COI a programmatic install and a saved open now fetch it; boot does not.
- A removed package's directory goes too since 2026-12-24 (`installed-tree-cleanup.ts`).
