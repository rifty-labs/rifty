---
area: npm-client
status: draft
title: A failed download beside a replaced package fails or passes by what npm fetches, not by what rifty needs
created: 2027-01-01
why: rifty fetches other archives than npm where a package is replaced (lightningcss → lightningcss-wasm), so the same registry fault fails one install and not the other; one failure rifty's own reachability would forgive (audit D04) still fails, as in npm
sources: [docs/backlog/npm-client/reference/fetch-failure-under-substitution-probe.mts, docs/backlog/npm-client/reference/fetch-failure-under-substitution-probe.out, docs/adr/npm-client/0665-npm-s-own-arborist-decides-the-tree-and-writes-the-lock.md, docs/public/compat/package-tooling.md, docs/backlog/npm-client/substitute-loses-optional-mark.md]
code: [packages/npm-client/src/install-packages.ts, packages/npm-client/src/install-tree.ts, packages/npm-client/src/internal/shadow/substitution.ts]
---

## Context

Measured 2027-01-01 on main 93c2a836ff, Node v24.16.0, npm 11.21.3 (the npm of `NPM_VERSION`):
`reference/fetch-failure-under-substitution-probe.mts` installs one set of manifests through rifty's
`install()` and through npm against a loopback registry that drops the connection on the listed
tarballs (`--ignore-scripts --fetch-retries=0`). Output: `reference/fetch-failure-under-substitution-probe.out`.
lc = `lightningcss@1.32.0` (needs `detect-libc`), replaced in rifty by `lightningcss-wasm`; watcher =
`@parcel/watcher@2.5.6` (needs `detect-libc`); plain, zwatch = packages without / with `detect-libc`.

| form | failing tarballs | npm | rifty |
|---|---|---|---|
| A lc + optional watcher (audit D04) | watcher, detect-libc | 1, nothing, no lock | throws `offline detect-libc`, nothing, no lock |
| B lc + optional watcher | watcher | 0, lc + detect-libc | 0, lc + twin; warns of watcher |
| C lc + optional watcher | detect-libc | 1 | throws |
| D lc + required watcher | watcher, detect-libc | 1 (`detect-libc`) | throws (`offline @parcel/watcher`) |
| E lc + required watcher | detect-libc | 1 | throws |
| F lc alone | detect-libc | 1 | 0, lc + twin; lock names detect-libc |
| G plain + optional watcher | watcher, detect-libc | 0, plain | 0, plain |
| H plain + optional watcher | detect-libc | 0, plain | 0, plain |
| I plain + optional watcher | watcher | 0, plain | 0, plain |
| J lc + optional watcher | none | 0 | 0 (native watcher binding skipped, ADR-0051) |
| K lc alone | none | 0 | 0 |
| L lc + optional zwatch | zwatch, detect-libc | 1 | throws |
| M plain + required watcher | detect-libc | 1 | throws |
| N lc + optional watcher | watcher, lightningcss-wasm | 0, lc + detect-libc | throws `offline lightningcss-wasm`, nothing |
| O lc alone | lightningcss-wasm | 0 | throws |
| P lc alone | lightningcss | 1 | 0 |
| Q lc + optional watcher | watcher, lightningcss | 1 | 0 |

npm's text on a failure: `npm error code ECONNRESET`, `network request to …/detect-libc-2.1.2.tgz failed`.
On a failure both write no `node_modules` and no lock. A and N again with the registry whole: 0 for both.

## Forms where the tree is the same (A–M): rifty fails where npm fails

No form has rifty stricter than npm. The audit row (D04, 2026-12-29) needs two corrections: its
"only detect-libc fails → exit 0" was F (no watcher); with the watcher (C) both fail. Its npm behavior
was "derived from the manifest, not run"; run here, npm fails on A too.

Inside rifty, A differs from G: after the replacement `detect-libc` is needed by the optional watcher
alone, as in G, yet A fails. ADR-0665 promises "What only a replaced package needs … rifty [asks] for no
archive … Asked again when an optional package fails"; the re-ask runs after every download
(`installPackages`, `leaveOutReplaced()` after the loop), while a failed download of a package Arborist
marks required throws in the loop (`leaveOut`). A four-line re-ask before that throw fixes A and not L:
the outcome then depends on the order of the packages.

## F, P, Q: rifty passes where npm fails

Declared: package-tooling.md row "Dependencies of a replaced package" ("what nothing else needs is
neither downloaded nor in `node_modules`") and ADR-0665 (above). rifty fetches neither `detect-libc`
(F) nor lightningcss's own archive (P, Q), so their failure does not reach it.

## N, O: rifty fails where npm passes — the archive of the twin

The mirror of P: rifty fetches `lightningcss-wasm`, which npm never asks for, and its failure fails the
install. The optional watcher plays no part (O, lc alone, is the same).

- Who: a fresh `npm install` of anything that brings lightningcss (the project itself, Vite 8.4.1's
  `^1.33.0`, compat lightningcss.md), with a registry that fails that one archive.
- Loud: yes, the install fails and writes nothing. The error of `install()` is the download's
  (`offline lightningcss-wasm` here) and does not say it stands in for lightningcss:
  `twinDownloadError` adds that only when a lock already has the twin (`origin` not null).
- Again with the registry whole: passes (N, second run).
