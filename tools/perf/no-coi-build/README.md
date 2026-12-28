# no-COI build bench

A page without COOP/COEP opens the sandbox and builds `project/` (Vite 7.3.6, React, TypeScript,
`@gravity-ui/uikit`, a few frontend libraries; npm's own lockfile) with `vite build`, by two routes.
Carrier of `docs/backlog/epics/no-coi-composable-sandbox`.

`project/` is also a CI fixture (`tests/integration/packed/no-coi-frontend-build.spec.ts`, `packed` lane:
probe and merge queue, not the PR run). Any edit to it → re-run
`tests/no-coi/fixtures/frontend-build-bench-node-dist.mts`; a changed lock → first vendor its new entries
(`tests/integration/fixtures/registry/no-coi-build/README.md`).

- **snapshot**, the user's route, the one the goal's numbers speak of: the embedder ships the
  project's dependencies as a snapshot. The bench makes it once per `run` as an embedder's CI does:
  `produceDependencySnapshot` of the published `@riftydev/workbench` (its `dist/`, bundled for
  Node), profile `frozen` (the installed tree, no replay archives), Brotli, from the same lockfile
  and registry. Served as `packages/workbench/README.md` says: the TAR with `Content-Encoding: br`,
  the browser decodes. On this project: replay gzip 25665 KB, frozen gzip 21918, frozen br 11905.
  Brotli encoding takes minutes of each `run`. The page applies it with
  `sandbox.toolchain.applySnapshot`, then writes the sources (the payload's `package.json` is the
  producer's canonical spelling; the project's overwrites it), builds. No registry is configured.
- **install**: the page writes the sources and runs `sandbox.toolchain.install` against
  `/npm-registry`, then builds. Install is an optional capability; these rows measure it.

Each route runs on memory and OPFS storage: four scenarios, `<route> · <storage>`.

```sh
flock /tmp/rifty-heavy.lock pnpm bench:no-coi-build run --out perf/no-coi-build-<name>.json  # 5 rounds
pnpm bench:no-coi-build report <file>             # its tables
pnpm bench:no-coi-build report <base> <head>      # the difference
pnpm bench:no-coi-build pairs --base <tree> --head <tree> --storage <memory|opfs> --out <file>  # boot: §"Not slower"
```

Node 24 and a browser from `pnpm install`. `run` rebuilds the packages itself.

- **Bytes and `dist`** compare across machines and load: `min`, the file count per stage, source
  groups and `dist` exactly. esbuild's hashed file names, and with them `gzip`, differ between
  checkouts of one source: 2026-12-24, `run --runs 0` of `8a317e5c0` and of a change outside the
  bundle's inputs, two checkouts: 10 of the start set's 15 names differ, gzip until built +21 to +26 B;
  names normalised, every bundled file is equal, gzip too. Across trees, read `min`; `gzip` to tens of
  bytes. `perf/no-coi-build-baseline.json` holds only them: `run --runs 0 --out
  perf/no-coi-build-baseline.json`.
- **Times and memory** compare only between files from one machine and one session.

## "Not slower"

Base and head are built once each (`pnpm build:libs` in each tree, right before: `dist` is not
tracked, and nothing tells a stale one from its commit's build) and run alternately in one session,
under `/tmp/rifty-heavy.lock`. Per time row, take the head/base ratio of each pair:

- the median ratio is above 1.05: fail;
- it is at or under 1.05, but the quartiles of the ratios lie on both sides of 1.05: more pairs;
- otherwise: not slower.

Quartiles: linear between order statistics, not rounded before the comparison. The reading plan is
fixed before the first pair: a row is read only at 10, 15, 20 and 25 pairs counted (boot: quiet
pairs); its verdict is the first reading that is not "more pairs"; the series stops when every row
has one, at the latest at 25 pairs taken, and a row still asking for more there has no verdict.
Nothing is dropped for its ratio, the threshold is never raised. Each tree's `dist` is hashed before
the first pair and after the last: a series whose hashes differ is void. Keep the record where a
reboot does not delete it (not `/tmp`).

**Boot** takes ~106 ms on memory and ~162 on OPFS in `pairs`, and a run strays from its side's
median of 5 by −4 to +6 ms (10th–90th percentile; PR #1008's smoke series, quiet pairs): a single
run cannot resolve 5%. It is decided by boot pairs:

```sh
flock /tmp/rifty-heavy.lock pnpm bench:no-coi-build pairs --base <tree> --head <tree> --storage memory --out <file>
```

- A pair is 5 boot-only runs per side, run by run in the order base, head, base2; base2 is the base
  tree again, the control. A side's value is the median of its 5. Each run: a fresh server and
  Chrome profile, localhost, up to ready.
- Uninspected. Playwright enables `Runtime` on the page and every worker; V8 then captures a
  200-frame stack with source positions for each error made, a whole-file re-parse for a module's
  frame (v8-debugger.cc `setMaxCallStackSizeToCapture`; v8-runtime-agent-impl.cc: `Runtime.enable`
  turns it on, so one session-level `Runtime.enable` here would bring it back). On 6614e72af's packages
  it re-parsed 3 files per boot (8.7–11.5 ms). A diff that moves such an error into a bigger chunk
  biases the ratio: PR #997's 1.060 on OPFS boot went with one (22 ms in an 885 KB chunk, 1.3 in
  base's; `map.md` item 2); the same trees (`e8016fffe` → `3e2937136`) uninspected: 0.998, control
  1.000, not slower at 10 quiet pairs of 12 (PR #1008's series). So boot runs start Playwright's
  full Chrome for Testing binary themselves (`chromium.executablePath()`, `--headless=new`, minimal
  switches; `run` gets Playwright's headless shell), speak only browser-level CDP (`Target.*`), and
  the page reports ready in its title: no load re-parses for a stack (PR #1008's count, same binary
  and launch: 0 of 8 loads per storage, 8 of 8 under Playwright).
- The launch. Both sides of a pair launch the same way; the absolute times are this launch's, not
  Playwright's and not a user's. `--disable-field-trial-config`: Chrome for Testing applies
  Chromium's test-only field-trial config by default and branded Chrome does not (Chromium
  `testing/variations/README.md`); a branded Chrome's server-delivered trials are not reproduced
  either. The launch still adds time inside the measured window (memory, same tree,
  PR #1008's A/B: base median 101.0 ms, 126.1 without the switch, 77.0 under Playwright; no pair
  quiet, load1 ≤ 3.5 before each, 4.1–5.8 after); while that time does not grow with the code, 1.05
  here lets through ~5.1 ms where under Playwright it let through ~3.9. Not established whether the
  overhead is additive.
- Quiet: load1 ≤ 4 before and after the pair, `uptime` recorded. Before a pair the command waits at
  most 5 min for load1 ≤ 3.5. A pair that is not quiet is kept in the record and not counted.
- The readings give head/base and base2/base quartiles side by side: a control far from 1 says the
  machine, not the code, moved.
- Both sides are bundled with this checkout's `consumer/` and esbuild from the trees' `dist` and
  package manifests (npm dependencies from each tree's `node_modules`): only the packages differ, and
  only `dist` is hashed. The command builds nothing.
- The record (`--out`, written after every pair): the plan, each tree's commit and hashes, every pair
  with its loads, `uptime` and runs, the readings at each checkpoint, the verdict (`not slower`,
  `fail`, `undecided` at the cap, `void`) once the hashes after the last pair are taken, `more pairs`
  before. A run that fails (over 30 s from launch to close: Chrome is killed; an error opening the
  sandbox, a crash, a server failure) ends the series without a verdict, the pairs before it in the
  record; the series is taken again from its first pair, under a new `--out`. The command ends
  with its tables.

**Apply, install and build** keep ordinary pairs, which the tool does not take: a pair is
`pnpm bench:no-coi-build run --runs 1 --out <file>` in the base tree, then in the head tree; per
scenario and step the head/base ratio of the two files' times; every pair counts (no quiet rule, no
base2), under the same plan. Each `run` rebuilds its own tree (`build:libs`; byte-equal on a repeat
so far, the hash shows whether it was) and runs its own tree's bench code: against a base before
PR #1008 the page's start set carries 142 B min (+38 gzip) more, the ready mark (group
`perf/no-coi-build`; `run --runs 1` and `0` on 6614e72af and on PR #1008, same dist). Hash each
tree's `dist` (the files `pairs` hashes) before the first pair and after the last. Never take a
series on a tree something else may rebuild meanwhile (`docs/process/traps.md`
no-coi-bench-dist-rebuilt).

## What a number is

- **Sandbox**: `consumer/` (page, worker, service worker) bundled by esbuild, minified, from the
  packages' `dist/` through `publishConfig.exports`, as an embedder's bundler would. Checked
  2026-12-17 against packed and installed tarballs: rifty's own files are the same. npm packages are
  the workspace's versions; a fresh `npm install` takes the newest in range (that day: −26 KB of the
  worker's 5.75 MB emitted). esbuild does not emit `new URL('./file', import.meta.url)`: the files a
  program's first use reads (ADR-0640) are placed as `packages/rifty/README.md` tells such a host,
  every `.wasm` of `@riftydev/runtime-js/dist` beside the Worker's files (`/worker/`),
  `application/wasm`, `no-cache`.
- **Bytes**: files the server sent, from its log, in one traced run per scenario: every rifty file,
  whatever its type, in the stage it is fetched in. `JS` is the bundle's chunks, `non-JS` the runtime
  files (`zlib.wasm` read by the build's first compression counts until built); `total` both. Before
  schema 4 the server sent JS only (any other path failed the run): an older file reads as all JS.
  A non-JS file's `min` is its size, its source group `file:<name>`. `gzip` is what is sent. A file belongs to the realm that runs it, one the worker and the child share to the worker;
  `child loads` is everything the child evaluates, most of it from the HTTP cache. `startSet` is what
  ready waits for: the requests that arrived before `createSandbox()` resolved, by the wall clock
  (§"What moved a number", the clock), less the
  files only what runs a program reaches (`no-coi-owner-program`, `no-coi-child-entry`; ADR-0620:
  fetched beside opening, never awaited by ready). `untilBuilt` is all until `vite build` exits. The
  embedder's data is counted apart: npm tarballs, and the snapshot (`dependency snapshot · KB`, the
  Brotli bytes sent); package metadata not at all. `startSet` is the same code on both routes: the
  route starts after ready. A file the bundler emits and nobody fetches is not counted: these bytes
  do not show that a capability is absent from the artifacts.
- **Sent by ready**: rifty's gzip bytes the server had handed to the socket when ready came (on
  `fast-4g`, a part once the link frees it), per timed run and
  network, whatever ready waited for: on a slow link what runs a program shares the wire with
  opening, so this exceeds `startSet`.
- **Source groups**: each minified byte goes through the bundle's source map to its source file;
  the group is read off the path (`builtin:<module>`, `<package>/<dir>`, `npm:<package>`).
- **Time**: `bootMs` runs from navigation to ready; `applyMs` (snapshot), `installMs` (install) and
  `buildMs` around the SDK call. `run` drives the page through Playwright: its times include the
  inspector's stack capture (§"Not slower", boot pairs).
  Every run has a fresh browser profile on disk and an empty HTTP cache.
- **within spread**: in `report`, the runs of base and head overlap, so the difference is not
  given. It proves neither a gain nor "not slower" (only pairs do), and more rounds only widen the
  ranges. Ranges of 5 runs part by chance in about 1 row of 100, of 3 runs in 1 of 10; a machine
  that got busier between the two files parts them too.
- **Networks**: `localhost`, and `fast-4g` (165 ms per request, 1,012,500 B/s shared by everything,
  the registry and the snapshot included). HTTP/1.1, so at most 6 requests at once. Registry answers come from a
  disk cache (`node_modules/.cache/rifty-no-coi-build`): npm's speed is not measured. Package
  metadata stays as first fetched; delete the cache on both sides or on neither.
- **Memory**: after a full GC, `jsHeap` = live JS objects, `backing` = ArrayBuffers (file contents)
  and strings V8 keeps outside the heap. Page and worker only. Between the steps, not the peak inside them.
- **Result file**: schema 4 (`scenarios`, `snapshot`: its id, profile, encoding, bytes; per stage
  `js` and `nonJs` beside `total`). `report` reads a schema 1 file (install route only) as the
  `install` rows; a scenario only one file has is named, not compared.
- **dist**: every run's files against `npm ci && vite build` in this Node, byte for byte. The
  report names every file that differs, and the esbuild of each side: the lockfile's in Node, its
  substitute in rifty. Runs that differ from each other, in `dist` or in the rifty files fetched in
  either phase, stop the bench.

## What moved a number

- `bcae21346` (ADR-0640; `run --runs 0` on its parent and on it, this bench), until built, every
  scenario: JS −84.3 KB min / −35.8 gzip (`runtime-js/zlib-engine`'s inline wasm), non-JS +63.2 /
  +27.0 (`zlib.wasm`, worker), total −21.1 / −8.9; before ready unchanged.
- 2026-12-24, the clock: before ready set the page's `readyAt` (the wall clock, anchored in its
  browser) against the server's `performance.timeOrigin + performance.now()`, anchored as
  Node started, a `run` earlier. Wall and monotonic clocks drift apart: 70 ms in one ordinary series
  on a macOS M2, where requests after ready were filed before it and the bench stopped (`not the
  traced run's rifty files startSet`); a smaller drift moves a request near ready silently. Each
  scenario's server now anchors to the wall clock as it starts, within 0.01 ms (an edge read across
  a time Node was off the CPU is read again), seconds before the page. `run --runs 0` on `8a317e5c0`
  and on this change: `min`, file counts and order per stage, groups and `dist` equal; bundled files
  equal but for hashed names.
- 2026-12-24, sent by ready: a part is stamped as it is handed to the socket, no longer after the
  write returns. The page can get the bytes and reach ready before Node takes the stamp: CI run
  51596725663 counted a file ready awaited as after it; locally, on 2 cores, the stamp came up to
  1.3 ms after the hand-off. Bytes may now count up to that much earlier; no `run --runs 0` field
  reads this stamp.

Not a CI lane, no budget.
