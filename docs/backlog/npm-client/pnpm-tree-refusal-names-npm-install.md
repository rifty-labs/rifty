---
area: npm-client
status: draft
title: Over a tree pnpm made, without `registryOrigin`, `vite build` is refused and the `npm install` the refusal names does not help
created: 2027-01-02
why: "the user does what the message says, gets exit 0, and the build fails with the same message; the way out is not named"
user_story: As a developer who ran `pnpm install` in a project, I want the command the refusal names to make `vite build` work, but today it exits 0 and nothing changes
sources: [docs/backlog/npm-client/reference/pnpm-tree-refusal-names-npm-install/probe.spec.ts, docs/backlog/npm-client/reference/pnpm-tree-refusal-names-npm-install/main.txt, docs/public/compat/package-tooling.md, "PR #2392"]
code: [packages/workbench/src/workers/workbench-owner-child-vfs.ts, packages/workbench/src/workers/node-entry-remote-fs.ts]
---

## Context

Found in the review of #2392, not caused by it. A COI Workbench whose host gave no `packageAcquisition.registryOrigin`,
Vite 7.3.6, pnpm 11.5.2 run as a guest. `reference/pnpm-tree-refusal-names-npm-install/probe.spec.ts` (how to run it is in
its head), output in `main.txt`, the product of `main` a6dc13fb0c, 2027-01-02, Chromium:

| typed after the refusal | answer | `node_modules/vite` after | `vite build` after |
|---|---|---|---|
| `npm install`, as the refusal says | "exit 0, npm: installed 11 package(s)" | "link to .pnpm/vite@7.3.6/node_modules/vite" | "exit 1 NotImplementedError: Not implemented: twin-catalogue.rollup@4.71.1.delivery (@rollup/wasm-node@4.71.1: Error: no connected HTTP registry: set registryOrigin, or run rifty's npm install)" |
| `rm -rf node_modules package-lock.json && npm install` | "exit 0, npm: installed 12 package(s)" | "a directory" | "exit 0" |

Beside it, on 2027-01-02 in the review of #2392, not printed by this probe but for the link in the first line (runs in brackets):

- `npm install` leaves `node_modules/vite` the link pnpm made, into `.pnpm`, where `rollup` has no WebAssembly build beside it (3).
- An open did not help either, on `main` before #2392 (it installed again: exit 1, the same text; 1) or since (it leaves the tree; 3).
- With `registryOrigin` the WebAssembly build comes while the program runs: `vite build` exit 0, nothing to repair.
- The same refusal over a tree npm made is right: one `npm install`, then exit 0.
- On Linux x64 Node 24.16.0 builds over pnpm's tree, exit 0.

Dedup: `linked-directory-gaps.md` has a link where a package has to go refused, nothing written, not this; `bundled-package-asks-for-a-twin.md`
is a package inside a tarball. Nothing in `docs/process/traps.md` or `docs/adr/README.md` §Declined concepts (searched: pnpm,
registryOrigin, twin).

## Question

What the refusal names over such a tree, or what `npm install` does with pnpm's links: not decided.

## Next

Owner npm-client. Trigger: work on the delivery refusal or on links `npm install` finds in `node_modules`.
