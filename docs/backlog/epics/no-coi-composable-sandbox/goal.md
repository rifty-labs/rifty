---
kind: epic
status: draft
title: Composable no-COI sandbox — take only the capabilities the program needs
created: 2026-12-17
value: A page without cross-origin isolation builds a real Vite project in a sandbox holding only what that build uses
user_story: As a developer embedding rifty in an ordinary page, I want to take only the sandbox capabilities my scenario needs, but today every no-COI sandbox ships the whole Node surface and grows with each fidelity fix
tier: robust
---

## Outcome

The embedder composes a no-COI sandbox from coarse capabilities (npm install, child
processes, server and preview, network, `vm`, WASI, threads, shell, OPFS storage) over a base
that is always present. What is not composed is not in the bundle. The full sandbox is the
same composition with everything in it. A ready "frontend build" set covers the scenario.

User, 2026-12-17: «в noCOI реальный проект на vite собирается и песочница под этот кейс имеет
минимальный размер, без компромисов по скорости и жестких компромисов по архитектуре».

## User scenario

On a page without COOP/COEP, with rifty from its published packages and the page's own
bundler: compose the frontend-build sandbox, write a real project (Vite 7, React, TypeScript,
`@gravity-ui/uikit` and a few ordinary frontend libraries), `npm install`, `vite build`, read
`dist/`. Same files as Node gives.

## Invariants

<!-- On main 1051f1db3 (`pnpm bench:no-coi-build`, raw: perf/no-coi-build-baseline.json; its gitSha
differs from main in no file of packages/):
I1 — false only as the scenario states it: nothing composes a frontend-build sandbox. With the stock
sandbox the rest holds today, 22 of 22 runs (memory and OPFS): install and `vite build` finish,
`dist/` is byte-equal to Node's. Node's side ran esbuild 0.28.2 from the lockfile, rifty its
substitute 0.28.0 (no-COI recipe): equal here, no proof for other projects.
I2 — false: no set exists. The build fetches code it has no use for by name: isomorphic-git +
@riftydev/git 174.0 KB min, shell 132.0, vm + QuickJS glue 81.5, WASI 16.8, worker_threads 14.0.
Whether a capability is needed is proven only by taking it out.
I3 — nothing to compare yet; the full sandbox's side (localhost medians, ms, memory / OPFS): boot
306 / 359, install 3889 / 5308, build 6216 / 5641.
I4 — false: `no-coi-toolchain-worker.ts` imports every capability for its side effects
(`registerNetBuiltins()`, runtime-js `builtins/index.ts`); no composition to be equal to.
I5 — false: a builtin left unregistered fails on import, not on use. runtime-js module loader without
`@riftydev/net/register-builtins`: `require('node:http')` → `ModuleLoadError` MODULE_NOT_FOUND
"Built-in 'node:http' is not implemented"; `require('http')` → "Cannot find module 'http'".
I6 — false: `tools/checks/client-bundle-budget.mjs` caps four start graphs (main, sw, generic,
toolchain), no set and no bytes fetched after ready. Today: 1713.9 KB min / 556.1 gzip before
ready, 2286.9 / 734.5 until the build ends. -->

- I1. The scenario completes; `dist/` is byte-equal to real Node's for the same lockfile.
- I2. The frontend-build set is minimal: taking out any one of its capabilities reds the
  scenario, and no code of an uncomposed capability is in its artifacts.
- I3. Boot, install and build of the scenario are not slower than the full sandbox's on the
  same commit; no check the full sandbox makes is skipped to get there.
- I4. One implementation: the full sandbox is the same code composed with everything, and
  every existing no-COI spec passes on it unchanged.
- I5. Importing an uncomposed Node module works; using it throws an error naming the
  capability to add. No read of it ever yields a value Node would not give.
- I6. The set has its own byte budget in CI: bytes before ready, and all rifty bytes
  fetched until the build ends.

## Decisions

- Coarse capabilities first; a single module may be offered separately, or in a lighter named
  variant, only where that saves much size (user, 2026-12-17: «крупные возможности в приоритете,
  модули и возможно их качество, если это значительно влияет на размер»). Agent's bar: 20 KB
  min in the frontend-build set. What a variant drops throws by name (I5).
- An absent module imports and fails on use (user, 2026-12-17: ok) — Vite imports `http` for
  a plain build. Partly supersedes ADR-0443 §2; the ADR comes with that PR.
- PR #760 is a source of ideas and code for small PRs, closed when this goal is done (user,
  2026-12-17).
- "Builds" is `vite build`. Dev server, HMR and preview come with the server capability.
- rejected route: runtime flags — violates Outcome (the code still ships).
- rejected route: a second, smaller worker beside the stock one — violates I4.
