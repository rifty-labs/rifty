---
area: npm-client
status: draft
title: Should a failed download fail the install when only an optional package needs it once lightningcss is replaced
created: 2027-01-01
why: rifty fetches other archives than npm where a package is replaced (lightningcss → lightningcss-wasm), so one registry fault can fail one install and not the other; a failure rifty's own tree could do without (audit D04) still fails, as in npm
sources: [docs/backlog/npm-client/reference/fetch-failure-under-substitution-probe.mts, docs/backlog/npm-client/reference/fetch-failure-under-substitution-probe.out, docs/backlog/npm-client/reference/fetch-failure-prototype-narrow.diff, docs/backlog/npm-client/reference/fetch-failure-prototype-deferred.diff, docs/backlog/npm-client/reference/fetch-failure-prototype-second-mark.diff, docs/adr/npm-client/0665-npm-s-own-arborist-decides-the-tree-and-writes-the-lock.md, docs/public/compat/package-tooling.md]
code: [packages/npm-client/src/install-packages.ts, packages/npm-client/src/install-tree.ts, packages/npm-client/src/internal/shadow/substitution.ts]
---

## Question

On A, L and R npm fails and rifty fails with it, though in rifty's tree only optional packages need the
archive that did not come. Keep failing as npm does, or forgive it? Three ways were prototyped
(§Prototypes); none is chosen.

## Context

Measured 2027-01-01 on main 93c2a836ff, Node v24.16.0, npm 11.21.3 (the npm of `NPM_VERSION`):
`reference/fetch-failure-under-substitution-probe.mts` installs one set of manifests through rifty's
`install()` with its `RegistryClient` and through npm (`--ignore-scripts --fetch-retries=0`) from one
loopback registry that drops the connection on the listed tarballs. Output beside it, `.out`. With 404,
500 or other bytes in place of the dropped connection every form ends the same (same output).
lc = `lightningcss@1.32.0` (needs `detect-libc`), replaced in rifty by `lightningcss-wasm`; watcher =
`@parcel/watcher@2.5.6`, zwatch, needy need `detect-libc` too; plain needs nothing.

| form | failing tarballs | npm | rifty |
|---|---|---|---|
| A lc + optional watcher (audit D04) | watcher, detect-libc | 1, nothing, no lock | throws on detect-libc, nothing, no lock |
| B lc + optional watcher | watcher | 0, lc + detect-libc | 0, lc + twin; warns of watcher |
| C lc + optional watcher | detect-libc | 1 | throws |
| D lc + required watcher | watcher, detect-libc | 1 (`detect-libc`) | throws (on watcher) |
| E lc + required watcher | detect-libc | 1 | throws |
| F lc alone | detect-libc | 1 | 0, lc + twin; lock names detect-libc |
| G plain + optional watcher | watcher, detect-libc | 0, plain | 0, plain |
| H plain + optional watcher | detect-libc | 0, plain | 0, plain |
| I plain + optional watcher | watcher | 0, plain | 0, plain |
| J lc + optional watcher | none | 0 | 0 (native watcher binding skipped, ADR-0051) |
| K lc alone | none | 0 | 0 |
| L lc + optional zwatch | zwatch, detect-libc | 1 | throws |
| M plain + required watcher | detect-libc | 1 | throws |
| N lc + optional watcher | watcher, lightningcss-wasm | 0, lc + detect-libc | throws on lightningcss-wasm, nothing |
| O lc alone | lightningcss-wasm | 0 | throws |
| P lc alone | lightningcss | 1 | 0 |
| Q lc + optional watcher | watcher, lightningcss | 1 | 0 |
| R lc + optional watcher, zwatch | watcher, zwatch, detect-libc | 1 | throws |
| S lc + optional watcher, zwatch | watcher, detect-libc | 1 | throws |
| T lc + required needy + optional watcher | watcher, detect-libc | 1 | throws |
| U plain + optional lc | lightningcss-wasm | 0, plain + lc + detect-libc | 0, plain; warns of lc |

Where npm or rifty fails, it writes no `node_modules` and no lock. A and N again with the registry
whole: 0 for both.

## A, L, R: rifty fails where npm fails

After the replacement `detect-libc` is needed by the optional watcher alone, as in G, yet A fails.
ADR-0665 asks again who needs what "when an optional package fails". It does (B: `detect-libc` came and
is not on disk), but after the loop over the downloads (`installPackages`: `leaveOutReplaced()`); a failed
download of a package Arborist marks required, by lc's edge, throws in the loop (`leaveOut`). Noted in
ADR-0665 §Corrections.

Against the audit row (D04, 2026-12-29): its "only detect-libc fails → exit 0" is F (no watcher); with
the watcher (C) both fail. Its npm behavior was derived from the manifest; run here, npm fails on A.

## Prototypes

Each a diff of `install-packages.ts` at 93c2a836ff, not merged. To repeat: `git apply` one, run the probe
with `NO_NPM=1`, `git checkout` the file. Forms not named end as on main; the 249 tests of eight
`installer*.test.ts` files pass with each.

| way | added lines | then installs | price |
|---|---|---|---|
| narrow: ask again before the throw (`…-narrow.diff`) | 4 | A | L and R still fail: the outcome depends on the order of the packages |
| deferred: keep the failure, throw after the loop if the package is still needed (`…-deferred.diff`) | 6 (6 removed) | A, L, R | S still fails: zwatch came and needs `detect-libc` |
| second mark: optional in rifty's tree, worked out beside Arborist's (`…-second-mark.diff`) | 30 | A, L, R, C, S | a second rule of what is optional; rifty passes on C and S too, where npm fails |

No way changes N or O. All three install where npm fails.

## F, P, Q: rifty passes where npm fails

Declared: package-tooling.md row "Dependencies of a replaced package" ("what nothing else needs is
neither downloaded nor in `node_modules`") and ADR-0665 ("rifty for no archive"). rifty fetches neither
`detect-libc` (F) nor lightningcss's own archive (P, Q), so their failure does not reach it.

## N, O: rifty fails where npm passes — the archive of the twin

The mirror of P: rifty fetches `lightningcss-wasm`, which npm never asks for, and its failure fails the
install. The optional watcher plays no part (O). Where lc itself is optional (U) the install passes
without it, with a warning.

- Who: a fresh `npm install` of anything that requires lightningcss (the project itself, Vite 8.4.1's
  `^1.33.0`, compat lightningcss.md), with a registry that fails that one archive.
- Loud: the install fails and writes nothing. What `install()` says does not name lightningcss: on 404
  or 500 `Failed to fetch tarball …/lightningcss-wasm-1.32.0.tgz: 404`, on a dropped connection only
  `fetch failed` (Node's words), no package at all, in A too. Only other bytes give "(substitute of
  lightningcss@1.32.0 …)"; for a failed download `twinDownloadError` adds that when a lock already has
  the twin. The terminal prints `npm: install failed: <those words>`, for other bytes a line of its own
  without lightningcss (`reportInstallError`, `packages/workbench/src/glue/npm-install-report.ts`; read,
  not run).
- Again with the registry whole: passes (N, second run).
