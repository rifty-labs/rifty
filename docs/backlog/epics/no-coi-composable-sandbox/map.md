## Items

Order; each is one PR.

1. Measurement: the scenario as a repeatable no-COI bench — every later PR reports against it: `pnpm bench:no-coi-build` (`tools/perf/no-coi-build/README.md`), baseline `perf/no-coi-build-baseline.json`
2. Smaller for everyone, from PR #760: QuickJS on selection · light page bundle · owner/child start without the import waterfall
3. Explicit builtin list at each worker entry instead of side-effect registration; behavior unchanged
4. Honest absence (I5), with the ADR
5. The stock owner worker composed from capabilities (I4)
6. The same for the child worker and the service worker
7. Public composition entry, the frontend-build set, packed-consumer proof, budget (I1, I2, I6)

## Open questions

- Does «минимальный размер» mean bytes fetched, or also bytes shipped — owner: user — goal Challenge 1; "fetched" alone is reachable by loading on first use
- Does the frontend-build set keep the project across a page reload (OPFS in the set) — owner: user — goal Challenge 2
- Does `npm run build` through `project.run()` work in the frontend-build set (shell in the set), or only `runBin` — owner: user — goal Challenge 3
- Does I3 also hold against the pre-epic baseline, and what spread counts as "not slower" — owner: agent — base and head of each PR on one quiet machine
- Shell + git out of the install path (goal Challenge 1) as part of item 2 — owner: agent — build it, then `pnpm bench:no-coi-build report`
- Which lighter variants clear 20 KB (legacy `url`, deep-equal, SharedArrayBuffer kernel code) — owner: agent — the bench of item 1, then a speed/size prototype

## Out of scope

- Vite 8 in no-COI: its bundler needs threads
- COI and isolate tiers; the builtin list may serve them later
