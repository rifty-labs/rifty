---
area: npm-client
status: draft
title: Declared ceiling — rolldown wasm twin requires SharedArrayBuffer (no-COI W1) and 1 GiB initial memory (COI W2)
created: 2026-12-11
why: "@rolldown/binding-wasm32-wasi (and @rolldown/browser) hardcode WebAssembly.Memory({ initial: 16384, maximum: 65536, shared: true }), blocking Vite 8 on no-COI and reserving 1 GiB per COI process"
user_story: As a Vite 8 user in rifty, I want Vite 8 to run on no-COI and without reserving 1 GiB of shared memory per process on COI, but today upstream rolldown's only wasm binding requires 1 GiB shared memory
blocked_by: []
sources: [ADR-0469, docs/backlog/npm-client/reference/registry-package-adaptations-evidence.md, docs/public/compat/vite-command.md]
code: [docs/backlog/npm-client/reference/registry-package-adaptations-evidence.md, docs/public/compat/vite-command.md]
---

## Context

Verified against `@rolldown/binding-wasm32-wasi@1.4.0` installed by `vite@8.4.2` (`npm install --ignore-scripts --os=rifty --cpu=wasm32` and `pnpm install --ignore-scripts` with `supportedArchitectures: { os: [rifty], cpu: [wasm32] }`):

- **W1 (no-COI):** `@rolldown/binding-wasm32-wasi@1.4.0` throws `ReferenceError: SharedArrayBuffer is not defined` on no-COI (since ADR-0694 the memory exists and the binding stops at `NotImplementedError: worker_threads.Worker`; `rolldown` 1.6.0 called directly prints it and does not end by itself, it has to be stopped, as in Node with a `Worker` that throws; Vite 8.0.16 and 8.1.7 print it and exit 1); `@rolldown/browser@1.5.0` also requires `shared: true`. No non-SAB rolldown wasm package exists on npm (checked 2026-12-11).
  Vite 8.4.6 with Vitest 5.1.2 does neither: it prints the refusal and hangs (2026-12-27; `overrides` put lightningcss 1.32.0 in, for without it `npm install` refuses `^1.33.0`, `lightningcss.version`). That refusal is the only end by name a new Vite 8 project has without COI: a wider lightningcss recipe alone would turn it into the hang, so W1 comes first.
- **W2 (COI):** `@rolldown/binding-wasm32-wasi@1.4.0/rolldown-binding.wasi.cjs:13646-13649` allocates `new WebAssembly.Memory({ initial: 16384, maximum: 65536, shared: true })` — 1,024 MiB (1 GiB) initial shared linear memory per process (up to 4 GiB max).
- **Fault-classes inventory record:** Class `substitution-environment`; Authority ADR-0469 + `rolldown-binding.wasi.cjs:13646-13649` + `docs/public/compat/vite-command.md`; Kill condition: upstream rolldown publishes a non-shared / lower-initial-memory wasm build.
- **Honest behavior:** no-COI should name the missing threads at launch or installed binding load (`distribution/nocoi-twin-delivery-and-w3`); COI runs with compat ⚠️ documenting the 1 GiB reservation.
