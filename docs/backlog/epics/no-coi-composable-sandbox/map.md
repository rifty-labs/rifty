## Items

Order; each is one PR.

1. Measurement: the scenario as a repeatable no-COI bench — every later PR reports against it: `pnpm bench:no-coi-build` (`tools/perf/no-coi-build/README.md`), baseline `perf/no-coi-build-baseline.json`
2. Smaller for everyone, from PR #760: QuickJS on selection · owner/child start without the import waterfall
3. Explicit builtin list at each worker entry instead of side-effect registration; behavior unchanged. It gives the composition a shape: the scenario on the composed set then goes in as the expected-failing e2e (`docs/backlog/README.md` §FIT 5) and the goal's `status` flips to `ready` once the user has also confirmed what the manager took for them (goal §Decisions), not before
4. Honest absence (I5), with the ADR
5. The stock owner worker composed from capabilities (I4)
6. The same for the child worker and the service worker
7. Public composition entry, the frontend-build set, packed-consumer proof that uncomposed code is in no emitted file, budget (I1, I2, I6); beside the set, each its own bench line: OPFS storage (the project survives a reload), shell (`npm run build`). Carried from item 5 row 3 (ADR-0622, 2026-12-20):
   - The page's reports follow the composition, not the options: on a set without vm, where every `vm` use throws, `capabilityReport` states `node:vm` `working` (`vmEngine: 'quickjs'`) or `degraded` (default), and `checkSandboxSupport` asks for `wasm` with `nonCoiVmEngine: 'quickjs'`.
   - From item 5 row 4 (ADR-0622, 2026-12-20): on a set without net the page keeps its preview. `capabilityReport` states `toolchain.dev-hmr` `working` while the call `sandbox.toolchain.startBin` rejects naming 'net'; the page still imports `@riftydev/net` for `mountToolchainPreview` (`sandbox.ts:1`, 6.6 KB min) and the SW keeps preview routing (4.6 KB, item 6). Nothing is mounted on the refusal (the page mounts after the owner's answer) and `restart()` relaunches no resident. `checkSandboxSupport` asks for a Service Worker, which child processes need anyway.
   - Absences grow the start set: `absent-builtins.ts` comes in with the `@riftydev/io` root, which the start graph loads. Measured by the cut plan's method (owner and child lists rewritten, snapshot · memory): vm + WASI absent, +2.2 KB min / +1.0 gzip before ready (stand-in factory 2.13, function tables 0.07; unlisted modules' tables are shaken out); `netAbsent` on top +0.6 / +0.2. Open: imported from a subpath that only the program and child modules reach, it would arrive with the first program (the bench's runner chunks), launch order unchanged; that subpath is an `@riftydev/io` change, item 7's to make
   - zlib is the host's choice (user, 2026-12-19; item 5, PR #967): the set without zlib (`zlibAbsent` in owner and child) builds a project that sets `build.reportCompressedSize: false`; under Vite's default config `vite build` exits 1 at `zlib.gzip` naming the capability, after writing `dist`. The entry offers both. Without zlib, cut plan's method on main `7e50610dc`: −14.7 KB min / −5.4 gzip before ready, −113.3 / −46.3 until built. Landed (2026-12-20): zlib's JS comes with the zlib group, not in the start set ready waits for — lib/zlib.js in its own generated file (`node-zlib.js`, importing nothing: `createNodeZlib` hands it io's primordials from its caller), `createNodeZlib` on `@riftydev/io/internal/zlib`, which only what composes zlib imports, and io's stream bindings no longer import the `streams/node` barrel that re-exports it (it tied the files in io's `dist` and in dev). Bench `--runs 0`, base `93189164c`, both routes, memory and OPFS: stock start set 569421 → 551892 B min (−17529), gzip −6135; until built −365 min (−525 / −522 gzip); same files per stage, the moved bytes in the zlib group's chunk the owner already fetched beside opening (195673 → 212837). io's `dist` keeps its chunks; a host loading it unbundled requests `internal/zlib.js` with the group. Cut plan's method, on `56780db99`: the set with zlib before ready −17541 / −6109 gzip, until built −450 / −144; `?zlib=none` +3 min (minifier names); child module ±0. Rows: packed toolchain (`provePackedZlibOutOfStartSet`), the set spec's owner start graph

## Open questions

- Does the user confirm what the manager took for them (goal §Decisions)? Answered 2026-12-18: bytes before ready and until built, OPFS, `runBin`. Open: I3 against each PR's base and the pre-epic code, I5 for every way in, git apart from shell — owner: user — the manager asks; the goal stays `draft` until then
- Shell's core (`worker shell`, 15.1 KB) is still fetched before ready on both routes; shell commands, git and isomorphic-git are no longer fetched until the build ends (main 99ea1ba5d, `3c73d40b0:perf/no-coi-build-baseline.json`). Is the core to leave the start set? — owner: agent — the composed set (item 5), then `pnpm bench:no-coi-build report`
- Which lighter variants clear 20 KB (legacy `url`, deep-equal; the SharedArrayBuffer kernel code is out: ADR-0617) — owner: agent — the bench of item 1, then a speed/size prototype

## Out of scope

- Vite 8 in no-COI: its bundler needs threads
- COI and isolate tiers; the builtin list may serve them later
