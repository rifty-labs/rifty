---
area: npm-client
status: draft
title: A lock entry with two integrity hashes is refused
created: 2026-12-24
why: npm takes the strongest hash of an `integrity` with several; rifty compares the whole text with one hash of the first algorithm, so a right tarball ends in `EINTEGRITY`
sources: [docs/backlog/npm-client/lock-resolved-origin-and-integrity-retry.md]
code: [packages/npm-client/src/fetch-and-unpack.ts, packages/npm-client/src/tarball-integrity.ts, packages/npm-client/src/tarball-cache.ts]
---

## Context

Found in the review of `npm ci` (rifty-labs/rifty PR #1427); the code is older, and rifty's
`npm install` over the first lock below ends the same. Not the question of
`lock-resolved-origin-and-integrity-retry`: there the bytes are wrong, here they are right.

Lock of `kleur@4.1.5` made by `npm install`, its `integrity` edited, then `npm ci`, npm 11.21.3,
Node 24, registry.npmjs.org, 2026-12-24:

| `integrity` | npm | rifty |
|---|---|---|
| `sha1-<right> sha512-<right>` | code 0, the text stays in both locks | `EINTEGRITY … expected sha1-… sha512-…, got sha1-…` |
| `sha1-AAAA sha512-<right>` | code 0 | not run |
| `sha1-<right> sha512-AAAA` | code 1 | not run |

For a required package the refusal is loud and comes before `node_modules` changes (`verifyAndCache`:
`actual !== spec.integrity`). An optional one is left out with a warning and the install goes on
(`install-packages.ts`, `leaveOut`; from code, not run).

## Question

Which tool writes such an entry? Expected in old locks, sha1 beside sha512, but not shown: over a lock with
sha1 alone npm 6.14.18, 7.24.2 and 11.21.3 (`install`, `install ms@2.1.3`) left sha1 alone; npm 5.10.0 does
not run on Node 24. A real project with one raises this.
