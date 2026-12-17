## Items

Order; each is one PR.

1. Measurement: the scenario as a repeatable no-COI bench — every later PR reports against it
2. Smaller for everyone, from PR #760: QuickJS on selection · light page bundle · owner/child start without the import waterfall
3. Explicit builtin list at each worker entry instead of side-effect registration; behavior unchanged
4. Honest absence (I5), with the ADR
5. The stock owner worker composed from capabilities (I4)
6. The same for the child worker and the service worker
7. Public composition entry, the frontend-build set, packed-consumer proof, budget (I1, I2, I6)

## Open questions

- Which lighter variants clear 20 KB (legacy `url`, deep-equal, SharedArrayBuffer kernel code) — owner: agent — the bench of item 1, then a speed/size prototype

## Out of scope

- Vite 8 in no-COI: its bundler needs threads
- COI and isolate tiers; the builtin list may serve them later
