---
area: npm-client
status: draft
title: Tailwind CSS 4 builds without cross-origin isolation
created: 2026-12-29
why: "`@tailwindcss/vite`, `/postcss` and `/cli` all scan with `@tailwindcss/oxide`, whose only wasm build starts threads that share memory; without COI a project with Tailwind 4 installs and `vite build` ends with `Not implemented: worker_threads.Worker.shared-memory`"
user_story: As a developer with a Vite 7 project and Tailwind 4 on a page without cross-origin isolation, I want `vite build` to write the CSS it writes in Node, but today it ends by name
sources: [docs/public/compat/incompatible-packages.md, docs/backlog/npm-client/rolldown-wasm-shared-memory-ceiling.md]
code: [tests/no-coi/no-coi-vite-older.spec.ts]
---

## Context

Probe 2026-12-29, `@tailwindcss/oxide-wasm32-wasi` 4.3.5 on Node v24.16.0, its bytes unchanged, only the `thread-spawn`
import replaced:

- The scanner uses rayon (`crates/oxide/src/scanner/mod.rs`, `par_iter`, `par_sort_unstable`). rayon-core 1.13.0 works on
  the current thread when starting one gives `Unsupported` (`registry.rs`, `default_global_registry`).
- It never gets that: `thread-spawn` that returns -1, -6, -52, -58 or -138 ends in the same `Os { code: 6, kind: WouldBlock }`
  and a panic. wasi-libc's `pthread_create` makes `EAGAIN` of any refusal.
- `RAYON_NUM_THREADS=1` still starts one thread. No other switch was found in the wasm or in `index.js`.
- Tailwind publishes wasm for `wasm32-wasip1-threads` only.

## Question

Does rifty build the scanner from Tailwind's sources without threads and install it as a substitute? By rayon's code it
would then run on the current thread; nobody has built it. It would be the first substitute whose bytes rifty makes.

Decide it together with rolldown (`rolldown-wasm-shared-memory-ceiling`): a new project has Vite 8, which rolldown stops
without COI anyway, so the scanner alone opens Vite 7 only (manager, 2026-12-29).
