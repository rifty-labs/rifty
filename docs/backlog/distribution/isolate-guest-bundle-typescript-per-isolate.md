---
area: distribution
status: draft
title: Every guest isolate holds and pre-parses the whole TypeScript compiler, which only invalid-JS `-e` classification reaches
created: 2026-12-24
why: about 5.5 MB of `guest.js`'s 8.8 MB text is the bundled TypeScript compiler, held and pre-parsed per isolate; without it a live isolate's RSS drops about 5 MiB and its heap 0.3 MiB, while one rare `-e` path reaches it.
sources: [PR-764, docs/backlog/runtime-js/node-cli-typescript-eval-context.md]
code: [packages/runtime-js/src/module-loader/node-eval-typescript.ts, packages/runtime-js/src/module-loader/node-eval-error.ts, packages/runtime-js/src/module-loader/tsconfig-preload.ts, packages/runtime-js/src/module-loader/generated/typescript-browser.js, packages/isolate-guest/scripts/build-guest.mjs]
---

## Context

Found by the isolate track's own-cost-per-`exec` branch (`t3/isolate-guest-own-cost-per-exec`, 2026-12-24); the
manager's decision the same day: not in that PR and not as a separate step now, filed here (reversible).

`guest.js` bundles `runtime-js/src/module-loader/generated/typescript-browser.js` (3 590 160 B source) behind two dynamic
`import()`s, so its module body runs only on first use but its text is held and pre-parsed by every isolate:
- `node-eval-typescript.ts`, loaded by `prepareNodeEvalCompiler` (`node-eval-error.ts`) only for `-e` code Acorn rejects
  as JavaScript: TypeScript-syntax detection and its diagnostic markers. rifty does not strip and run TypeScript;
  `--input-type=*-typescript` throws `NotImplementedError('runtime-js.node-eval-typescript-context')` before it
  (`runtime-js/node-cli-typescript-eval-context`).
- `tsconfig-paths.ts`, loaded only by `preloadTsconfigPaths()` (opt-in `autoDiscoverTsconfigPaths`); `isolate-guest/src`
  calls neither, so in the guest these bytes are unreachable.

Measured (linux-x64 WSL2, Node 24.16.0, isolated-vm 7.0.2, unlocked, n 40 — an indication, not a paired row; scratch
`variant.mjs stub-ts`, not kept): the branch's bundle at its cjs-lexer step (head `41ee6ff53` is within 2 KB) as built vs
the same build with `typescript-browser.js` replaced by `export default {SyntaxKind:{}}` (a broken guest, the cost only):

| | as built | TypeScript stubbed |
|---|---:|---:|
| `guest.js` bytes | 8 775 351 | 3 305 323 |
| isolate used heap after the bundle's top-level | 5.10 MiB | 4.78 MiB |
| isolate total heap | 8.00 MiB | 7.52 MiB |
| process RSS per live isolate | 15.4 MiB | 10.5 MiB |
| top-level run time | unchanged within noise | |

Not measured: the `memoryLimitMb` floor (`runCode` about 12, `exec` about 14, isolate-host README §API; the bundle's text
is charged as an external string, `perf/isolate-guest-bundle-minify-whitespace` §Challenge — 5.5 MB less text would
likely lower it); the worker's code-cache size; how often guests reach the `-e` path.

What a bundle without it needs (no carrier chosen): invalid-JS `-e` answering as now (detection + markers, same errors)
with the compiler either loaded into the isolate on first use (a second script the worker compiles and caches, or a
smaller classifier) or run outside the isolate; whether a host-side carrier falls under the user's hold (2026-12-24:
«оптимизируй только то, что касается внутренностей rifty, там где замедляет isolates-vm не трогай пока») is open.
`tsconfig-paths.ts` can leave the guest bundle on its own (unreachable there). Neither carrier checked against the
poisoned-realm rule.

Prior art, not ported: PR #764 (open, a source of ideas only for this track) splits the classifier into a lazy minified
`dist/eval-ts.js` loaded through a one-shot host function `loadEvalTs`, stubs `tsconfig-paths` and other modules
(`isolate-guest-trim.mjs`), and states `guest.js` 8.3 → 2.4 MB; it does so beside its V8 startup snapshot, which this
track does not take.

Overlap: `perf/isolate-guest-bundle-minify-whitespace` (same bytes; minifying shrinks the compiler's text too — how much
of that item's gain the compiler's removal takes is estimated, not measured). Dedup 2026-12-24: no item, trap or declined
concept on the compiler in the guest bundle; neighbours `distribution/isolate-guest-load-cost-per-call`,
`runtime-js/node-cli-typescript-eval-context`, PR #764.
Owner: isolate track. Trigger: work on the guest's memory floor or per-isolate RSS.

## Challenge

challenge: 2026-12-24 — not run (factual capture; no direction adopted)
