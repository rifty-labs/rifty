## Items

Order; each is one PR.

1. Measurement: the scenario as a repeatable no-COI bench — every later PR reports against it: `pnpm bench:no-coi-build` (`tools/perf/no-coi-build/README.md`), baseline `perf/no-coi-build-baseline.json`
2. Smaller for everyone, from PR #760: QuickJS on selection · owner/child start without the import waterfall
3. Explicit builtin list at each worker entry instead of side-effect registration; behavior unchanged. It gives the composition a shape: the scenario on the composed set then goes in as the expected-failing e2e (`docs/backlog/README.md` §FIT 5) and the goal's `status` flips to `ready` once the user has also confirmed what the manager took for them (goal §Decisions), not before
4. Honest absence (I5), with the ADR
5. The stock owner worker composed from capabilities (I4)
6. The same for the child worker and the service worker
7. Public composition entry, the frontend-build set, packed-consumer proof that uncomposed code is in no emitted file, budget (I1, I2, I6); beside the set, each its own bench line: OPFS storage (the project survives a reload), shell (`npm run build`)

## Open questions

- Does the user confirm what the manager took for them (goal §Decisions)? Answered 2026-12-18: bytes before ready and until built, OPFS, `runBin`. Open: I3 against each PR's base and the pre-epic code, I5 for every way in, git apart from shell — owner: user — the manager asks; the goal stays `draft` until then
- Shell + git out of the install path (goal Challenge 1) as part of item 2 — owner: agent — build it, then `pnpm bench:no-coi-build report`. On main 99ea1ba5d neither shell commands nor git is fetched until the build ends (`perf/no-coi-build-baseline.json`)
- Which lighter variants clear 20 KB (legacy `url`, deep-equal, SharedArrayBuffer kernel code) — owner: agent — the bench of item 1, then a speed/size prototype

## Out of scope

- Vite 8 in no-COI: its bundler needs threads
- COI and isolate tiers; the builtin list may serve them later
