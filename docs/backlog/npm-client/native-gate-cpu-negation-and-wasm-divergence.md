---
area: npm-client
status: draft
title: nativeSupported diverges from npm-install-checks on negated cpu lists and cpu:["wasm"]
created: 2026-12-11
why: native-gate.ts admits any cpu list containing a '!' entry (including ["!wasm32"] and ["x64", "!wasm32"]) and both 'wasm' and 'wasm32', while real npm (npm-install-checks) under arch='wasm32' (ADR-0601) rejects ["wasm"], ["!wasm32"], and ["x64", "!wasm32"] with EBADPLATFORM
sources: [PR #774 review round 1 2026-12-11, ADR-0051, ADR-0156, ADR-0601, docs/backlog/npm-client/reference/cpu-as-a-string/probe.mts, docs/backlog/npm-client/reference/cpu-as-a-string/main.txt]
code: [packages/npm-client/src/native-gate.ts]
---

## Context

Observed 2026-12-11 during PR #774 cross-review (`t3/guest-arch-wasm32`, ADR-0601).
Deduped against `docs/process/traps.md` and `docs/adr/README.md` §Declined concepts
(no match; ADR-0156 amended ADR-0051 to admit `wasm32` alongside `wasm`).

`nativeSupported` (`packages/npm-client/src/native-gate.ts:15`) evaluates:

```ts
return cpu.includes('wasm') || cpu.includes('wasm32') || cpu.some((c) => c.startsWith('!'));
```

Oracle run (Node `v24.16.0`, npm `11.21.3`, `npm-install-checks` `checkPlatform`
with `process.platform='rifty'`, `process.arch='wasm'` / `'wasm32'` vs
`nativeSupported`):

| `cpu` | `nativeSupported` | `npm-install-checks` (`wasm`) | `npm-install-checks` (`wasm32`) |
|---|---|---|---|
| `["wasm32"]` | `true` | `EBADPLATFORM` | `ok` |
| `["wasm"]` | `true` | `ok` | `EBADPLATFORM` |
| `["!wasm32"]` | `true` | `ok` | `EBADPLATFORM` |
| `["!wasm"]` | `true` | `EBADPLATFORM` | `ok` |
| `["x64", "!wasm32"]` | `true` | `EBADPLATFORM` | `EBADPLATFORM` |

A `cpu` that is one string, not a list (2027-01-02, `main` 3b44a6bb6e; `reference/cpu-as-a-string/`: `probe.mts`,
`main.txt`; rifty's `npm` shell command in Node, both tiers): by the code `nativeSupported` returns `true` for a non-array. `"cpu":
"x64"` required: exit 1, `npm: install failed: EBADPLATFORM Unsupported platform for p0@1.0.0: wanted {"cpu":"x64"}
(current: {"os":"linux","cpu":"wasm32","libc":"glibc"})`, where `["x64"]` gives the `ENATIVEUNSUPPORTED` compat
`incompatible-packages.md` names; optional: left out, `npm: skipped optional dependency p0@1.0.0 (os: undefined)`.
npm 11.21.3 on x64 places both. `tools/registry/src/lock-tarballs.ts` `npmChecks` has its own `checkList` with
`entry.startsWith` (the lock lane's start, not a user's path): by the code a non-string entry throws there.
`locks.mjs` (`git ls-files '*lock.json'`): `195 files, 195 JSON, 7723 os/cpu/libc fields, 0 with a non-string`.

Pre-existing defect: any `'!…'` element admits the whole array (even
`["!wasm32"]` or `["x64", "!wasm32"]`), whereas `npm-install-checks` checks both
inclusion and exclusion against `process.arch`. Post-ADR-0601 divergence:
`nativeSupported` still admits `["wasm"]` alongside `["wasm32"]` (ADR-0156),
while guest `process.arch` is now `'wasm32'` (so real npm/pnpm reject
`["wasm"]`). No inspected real npm package currently hits these rows, so starter
install trees are unchanged.

## Question

Owner: `npm-client`. Trigger: a real package declaring negated `cpu` constraints
(e.g. `"!wasm32"`) or `cpu: ["wasm"]` where rifty's installer diverges from real
npm/pnpm. Should `nativeSupported` mirror `npm-install-checks`'s `checkList`
semantics against the guest architecture (`'wasm32'`) — rejecting `"!wasm32"`
and mixed inclusion+exclusion lists (amending ADR-0051 D1), and deciding whether
legacy `cpu: ["wasm"]` stays admitted under ADR-0156 or aligns strictly to
`'wasm32'`?
