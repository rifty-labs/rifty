# ADR 0684: npm image carries the loader analysis of its files

Status: Accepted
Date: 2026-12

> TL;DR: the npm image (ADR-0612) ships, as its second line, this tree's `analyzeModule` of each of its `.js`/`.cjs` files keyed by path + byte length + SHA-512; a guest process loading a file under the image root whose just-read bytes match takes that record (ADR-0572's `precomputedAnalysis`) and skips `detectSyntax`, `analyzeCjsSource`, `assertCjsFunctionBody`. Anything else computes as on main.

## Context

Each npm command loads ~540 of the image's files (2.8 MB, npm 11.21.3, `npm install`), and each process runs the loader's three passes over every one: ~270 ms of a process's start on the measuring machine (below). The bytes never change after build: the mount refuses writes (`EROFS`/`EXDEV`). ADR-0572 already gives the loader a lookup `(bytes, path) → ModuleAnalysis | undefined` whose record stands for the three passes; the isolate host feeds it from its template. No npm case in the loader is needed, only a second feeder.

## Decision

1. **Computed at image build** (`tools/publishing/npm-image.mjs`) by this tree's `analyzeModule` (`analysisTableText`, bundled from `runtime-js/src/module-loader/analysis-table-text.ts`; build-only, not exported): JSON `{ path: [sha512 base64, length, ModuleAnalysis] }`, files with an analysis only (1140 of npm 11.21.3: 589 223 bytes, +131 KB gzip). Image = index line, table line, file bytes; one decoded-digest pin covers all.
2. **Hit only** for a path under the image root that has a row, bytes of equal length and equal SHA-512 (runtime-js's sync `Sha512`). The bytes are the ones the read just returned (after any `registerHooks` load hook: another source misses; a twin's target path is outside the root). Same path, other bytes → computes. A row is never found by a path outside the root: a guest-writable copy of an image file computes.
3. **Records are owned**: parsed with load-time `JSON.parse`, every object null-prototype and frozen; `Object.prototype` pollution adds nothing to a row. The lookup's module has no load-time effect (`/* @__PURE__ */` decoder, `primordials` read at lookup creation): the page's bundle, which imports `runtime-js/internal` but never looks up, keeps none of it (packed `main`'s unused-io budget).
4. **COI Workbench**: the owner keeps the line beside the mounted image; `npm.analysis` on the existing kernel dispatcher returns it (empty before mount; unregistered at project close), `replace` and `fallback` modes alike. The line is one binary reply: it must fit the guest ring (kernel `DEFAULT_PAYLOAD_CAPACITY`, 1 MiB; 589 224 B frame today); over it a guest's ask errors and the lookup is off. Every guest process gets the lookup; it asks once, at its first load of a path under the image root (a process that never loads one never asks). Empty → asked again next time; a throw or an unparsable line → off for that realm (main's path).
5. **no-COI SDK**: npm runs in the owner realm (`runNoCoiProjectCommand`), which holds the line: lookup built from it, no RPC. Child Workers (npm inside `npm run` scripts) stay on main's path (`docs/backlog/runtime-js/npm-image-analysis-no-coi-children.md`).
6. **Re-pin trade.** A change to `analyzeModule`'s output changes the image's bytes, so its pins (decoded digest + size in `npm-image.ts`, gzip pin in `esbuild-legacy-retirement.mjs`) must move with it. Static `pr:check` lane `check:npm-image-pin` (`tools/publishing/npm-image-pin.mjs`, ~1.5 s, no build) checks the decoded pins — any machine builds those bytes; the gzip's are its zlib's (header OS byte), so that pin stays CI's build stage (`check:esbuild-legacy-retirement`) — and reds with the cause and the command (`pnpm npm-image:pin`, which writes all three), and reds a table line one reply cannot carry, with both numbers; `npm-image.test.ts` rethrows a digest mismatch with the same text.
7. **Build engine is an input.** A record is computed under the build's Node V8 and taken by the browser's: `tests/browser-unit/npm-image-analysis.spec.ts` recomputes every row (1140, ~1 s) in a guest realm from the mounted image's bytes and requires deep equality.

### Trust

A guest cannot write a row: the line is built in CI from the vendored tarball, pinned by digest, read by the owner. It cannot plant bytes at an image path (`EROFS`). In the no-COI shared realm a guest patching intrinsics the digest uses (typed arrays) changes the digest computed over the image's own bytes: a miss, main's path. Wrong record for other bytes needs a SHA-512 collision.

### Measured

Chromium, Vite dev, loaded shared machine, one `npm install` process in the COI Workbench, 539 image files / 2 806 277 bytes, three runs, coverage off (`tests/browser-unit/npm-image-analysis.spec.ts` "measured"):

| | run 1 | run 2 | run 3 |
|---|---|---|---|
| added: request + parse + record build | 4.7 ms | 5.1 ms | 4.7 ms |
| added: SHA-512 of the loaded files | 9.0 ms | 10.6 ms | 9.1 ms |
| removed: `detectSyntax` | 47.7 ms | 50.9 ms | 47.5 ms |
| removed: `analyzeCjsSource` | 173.8 ms | 198.2 ms | 165.3 ms |
| removed: `assertCjsFunctionBody` | 55.0 ms | 56.5 ms | 52.3 ms |

## Consequences

- npm's files take 0 of the three passes on both hosts (CDP precise coverage over every guest Worker); guest `.js` and `node_modules` files still take them.
- Image +131 604 B gzip, +589 224 B decoded (hashed by the Worker's digest check); generic bundle untouched. In `replace` mode the image is fetched on the first shell line / project command (main), so a program that never runs npm pays these too; the table's parse and the per-file SHA-512 are lazy (0 for it).
- An analyzer change re-pins the image (decision 6).
- Follow-up: no-COI child Workers (decision 5).
