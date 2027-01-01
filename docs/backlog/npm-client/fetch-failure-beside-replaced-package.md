---
area: npm-client
status: draft
title: Should a failed download fail the install when only optional packages need it once a package is replaced
created: 2027-01-01
why: rifty fetches other archives than npm where a package is replaced (lightningcss → lightningcss-wasm), so one registry fault can fail one install and not the other; a failure rifty's own tree could do without (audit D04) still fails, as in npm
sources: [docs/backlog/npm-client/reference/fetch-failure-under-substitution-probe.mts, docs/backlog/npm-client/reference/fetch-failure-under-substitution-probe.out, docs/backlog/npm-client/reference/fetch-failure-prototype-narrow.diff, docs/backlog/npm-client/reference/fetch-failure-prototype-deferred.diff, docs/backlog/npm-client/reference/fetch-failure-prototype-second-mark.diff, docs/adr/npm-client/0665-npm-s-own-arborist-decides-the-tree-and-writes-the-lock.md, docs/public/compat/package-tooling.md]
code: [packages/npm-client/src/install-packages.ts, packages/npm-client/src/install-tree.ts, packages/npm-client/src/internal/shadow/substitution.ts]
---

## Question

On A, C, L, R, S, Z, AC and AE npm fails and rifty fails with it, though in rifty's tree only optional
packages need the archive that did not come. On C and S one of them has all else it needs; on the others
none has. Keep failing as npm does, or forgive it, and on which forms? Three ways were prototyped
(§Prototypes); none is chosen.

## Context

Measured 2027-01-01 on main 93c2a836ff, Node v24.16.0, npm 11.21.3 (the npm of `NPM_VERSION`):
`reference/fetch-failure-under-substitution-probe.mts` installs one set of manifests through rifty's
`install()` with its `RegistryClient` and through npm (`--ignore-scripts --fetch-retries=0`) from one
loopback registry that drops the connection on the listed tarballs. Output beside it, `.out`. With 404,
500 or other bytes in place of the dropped connection every form ends the same (same output). lc =
`lightningcss@1.32.0` (needs `detect-libc`), replaced in rifty by `lightningcss-wasm`; watcher =
`@parcel/watcher@2.5.6`, zwatch, needy need `detect-libc` too; plain needs nothing. se =
`sass-embedded@1.100.0` (its manifest cut: no native packages, not all it needs), replaced by `sass`;
needs-rxjs needs `rxjs`, as se does, and `rxjs` needs `tslib`; needs-tslib, zneeds-tslib need `tslib`,
wrap needs zneeds-tslib.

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
| V plain + optional lc, zwatch | zwatch, detect-libc | 0, plain | 0, plain; warns of both |
| W plain + optional lc, zwatch | detect-libc | 0, plain | 0, plain; warns of both |
| X se alone | sass | 0, se + what it needs | throws on sass |
| Y se alone | chokidar (needed by sass) | 0, se + what it needs | throws on chokidar |
| Z se + optional needs-rxjs | needs-rxjs, rxjs | 1 | throws on rxjs |
| AA se alone | immutable (needed by se and by sass) | 1 | throws |
| AB `esbuild@0.28.0` alone | esbuild-wasm | 0, esbuild | throws on esbuild-wasm |
| AC se + optional needs-rxjs | needs-rxjs, tslib | 1 | throws on tslib |
| AD se + optional needs-tslib | needs-tslib, tslib | 1 | 0, se + sass; warns of needs-tslib |
| AE se + optional wrap | zneeds-tslib, tslib | 1 | throws on tslib |

Where npm or rifty fails, it writes no `node_modules` and no lock; one that was there stays. A and N again
with the registry whole: 0 for both.

## A, L, R, Z, AC, AE: rifty fails where npm fails

After the replacement `detect-libc` is needed by the optional watcher alone, as in G, yet A fails.
ADR-0665 asks again who needs what "when an optional package fails". It does (B: `detect-libc` came and is
not on disk), but after the loop over the downloads (`installPackages`: `leaveOutReplaced()`); a failed
download of a package Arborist marks required, by lc's edge, throws in the loop (`leaveOut`). Noted in
ADR-0665 §Corrections. Where lc is optional itself (V, W) nothing throws: lc goes too, as in npm, though
rifty's twin needs no `detect-libc`.

The order of the packages decides on main already: on AD needs-tslib fails first and npm's `optionalSet`
takes `tslib` along (its other dependent, `rxjs`, is left out by then); on AE `tslib` fails first and
throws.

Against the audit row (D04, 2026-12-29): its "only detect-libc fails → exit 0" is F (no watcher); with the
watcher (C) both fail. Its npm behavior was derived from the manifest; run here, npm fails on A.

## Prototypes

Each a diff of `install-packages.ts` at 93c2a836ff, not merged. To repeat: `git apply` one, run the probe
with `NO_NPM=1`, `git checkout` the file. Forms not named end as on main. With each pass the 249 tests of
`packages/npm-client/src/installer{,-concurrency,-native-policy,-peer-optional,-shadow-shims}.test.ts` and
`installer-{replaced-package-dependencies,sass-embedded-substitution,wasm-binding}.contract.test.ts`.

| way | added lines | then installs | price |
|---|---|---|---|
| narrow: ask again before the throw (`…-narrow.diff`) | 4 | A, Z, AC | C and S still fail; so do L, R and AE, by the order of the packages alone |
| deferred: keep the failure, throw after the loop if the package is still needed (`…-deferred.diff`) | 6 (6 removed) | A, L, R, Z, AC, AE | C and S still fail: watcher (C) or zwatch (S) came and needs `detect-libc` |
| second mark: optional in rifty's tree, worked out beside Arborist's (`…-second-mark.diff`) | 30 | A, L, R, Z, AC, AE, C, S | a second rule of what is optional; what else the dropped packages needed stays on disk, needed by nobody (Z: `tslib` of `rxjs`) |

No way changes N, O, V, W, X, Y or AB. Every form a way adds is one where npm fails.

## F, P, Q, AD: rifty passes where npm fails

F, P and Q are declared. F (`detect-libc`): package-tooling.md row "Dependencies of a replaced package" ("what nothing
else needs is neither downloaded nor in `node_modules`") and ADR-0665 ("rifty for no archive"). P, Q
(lightningcss's own archive): the same row ("fetched in place of the replaced package's") and compat
lightningcss.md. rifty fetches none of them, so their failure does not reach it.
AD is no rule: the order of the packages (above).

## N, O, X, Y, AB: rifty fails where npm passes — the archives of the twin

The mirror of P: rifty fetches `lightningcss-wasm`, which npm never asks for, and its failure fails the
install; so do `esbuild-wasm` (AB), `sass` and what only it needs (X, Y; on `immutable`, which se needs
too, npm fails as well: AA). The optional watcher plays no part (O). Where lc itself is optional (U) the
install passes without it, with a warning.

- Who: `npm install` with nothing cached, without a lock or over one npm wrote (probe, "O over the lock
  npm wrote"), of anything that requires lightningcss (the project itself, Vite 8.4.1's `^1.33.0`, compat
  lightningcss.md), `esbuild` or `sass-embedded`, with a registry that fails one such archive.
- Loud: the install fails and writes nothing. What `install()` says does not name the replaced package: on
  404 or 500 `Failed to fetch tarball …/lightningcss-wasm-1.32.0.tgz: 404`, on a dropped connection only
  `fetch failed` (Node's words), no package at all, in A too. Only other bytes of the twin itself (not of
  `chokidar`, Y) give "(substitute of lightningcss@1.32.0 …)"; for a failed download of the twin
  `twinDownloadError` adds that when a lock already has it. The terminal prints `npm: install failed:
  <those words>`, for other bytes a line of its own without the replaced package (`reportInstallError`,
  `packages/workbench/src/glue/npm-install-report.ts`; read, not run).
- Again with the registry whole: passes (N, second run).
