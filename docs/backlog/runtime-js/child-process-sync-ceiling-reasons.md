---
area: runtime-js
status: draft
title: "Remaining synchronous child forms beyond inherited Node programs"
created: 2026-11-18
why: "Buffered and mixed descriptors and execFileSync still refuse existing commands. esbuild-wasm uses execFileSync with input."
sources: [docs/adr/runtime-js/0595-child-process-commands-run-by-the-host-s-executor.md, docs/adr/runtime-js/0443-named-loud-builtin-members-for-linked-unsuppliable-edges.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/child_process-spawn-sync.ts, packages/runtime-js/src/builtins/child_process-sync.ts, packages/runtime-js/src/ipc/handlers.ts]
---

## Context

ADR-0595 covers failed starts and COI Workbench `spawnSync` of a Node program
with inherited descriptors. pnpm's default dependency check uses this route via
execa, which passes three `'inherit'` entries. Fresh pnpm 11.5.2 now starts
`pnpm install` and reports its exit 1. Opening `pnpm-lock.yaml` still fails
as in direct install (`backlog/runtime-js/fs-read-stream-node-source`).

Remaining COI cases include captured or mixed output, supplied input, timeout,
other commands and `execFileSync`. Node v24.16.0 returns status 0 and stdout
`["two words"]` for `spawnSync('node', ['show.js', 'two words'])` with a script
printing the arguments as JSON. Preserve literal argv and live descriptor order.

**Blocker.** COI: the `execSync` RPC carries only `node <script>` stdout back to a
caller blocked in `Atomics.wait`, argv split on whitespace (`handlers.ts`).
Its private stdin pipe takes `input` within one request. A general sync child needs
- a live route from the dispatcher realm to the blocked caller's stdio (fd 1/2
  bytes while the caller cannot run its event loop), for `stdio: 'inherit'`;
- stdin pass-through from the caller's fd 0 to the child;
- the child's `status`/`signal`/`output` returned on unblock.

The inherited program route supplies all three for open descriptors. Keep
`execSync`'s distinct preflight and command parsing separate.

No-COI and the isolate host have no blocking channel to a child.

Acceptance with a package: `require('unrs-resolver')` 1.13.0 (jest 30 has it) in a fresh project gives a working
resolver. `napi-postinstall` 0.3.8 gets the WASM build by
`execSync('npm install --prefix … --cpu=wasm32 --force …', { stdio: 'pipe' })` from an `execFileSync` child. The
install itself runs by `exec` (`tests/{browser-unit,no-coi}/npm-fallback.spec.ts`, `inner.cjs`).

Owner: runtime-js. Trigger: an existing command outside the inherited program route.
