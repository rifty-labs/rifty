---
area: npm-client
status: draft
title: After `pnpm install` the next open of the project replaces pnpm's tree with rifty's, without a word
created: 2027-01-02
why: the links of pnpm's tree and the user's edits in it are gone after an open, the project stays healthy, and the next `pnpm install` says "Already up to date" over a tree that is not its own
user_story: As a developer who uses pnpm in the Workbench, I want the tree `pnpm install` left to be there when I open the project again, but today rifty's is in its place
sources: [docs/backlog/npm-client/reference/pnpm-tree-replaced-at-open/probe.spec.ts, docs/backlog/npm-client/reference/pnpm-tree-replaced-at-open/main.txt, docs/adr/playground/0635-a-project-opens-without-its-packages-and-the-user-restores-them.md, docs/public/compat/package-tooling.md]
code: [packages/workbench/src/workers/owner-package-state.ts, packages/workbench/src/glue/package-mutation-executor.ts]
---

## Context

D88, S3. Found while PR #2342 was reviewed.

`main` ca27583546, 2027-01-02, Chromium, COI, the public `openWorkbench`, persistence `required`; the page loaded again before the
open. rifty's `npm install`, then pnpm 11.5.2, an edit by hand in a package, an open, the next installers; the same commands on
Node v24.16.0 with npm 11.21.3 and the same pnpm. `reference/pnpm-tree-replaced-at-open/probe.spec.ts`, its output `main.txt`:

| `pnpm install`, package.json as it was | the install record | paths of `node_modules` not as on Node | the edit |
|---|---|---|---|
| after it | gone | 0 | |
| the project opened again | trusted | 14 | gone; on Node it loads |
| then `pnpm install` | trusted | 14 | gone; on Node it loads |
| then `npm install` | trusted | 0 | gone, on Node too |

Health is `healthy` at the open. `require` of each dependency answers as on Node after every step, and
`pnpm-lock.yaml` is as on Node. The same after `pnpm add` and after `pnpm install` with a dependency added to package.json, 21 paths
instead of 14; there only `npm install` and then `pnpm install` were run after the open.

pnpm was run by `node` from a program, and once typed in the terminal (`node …/pnpm.mjs install`): the same after the open.

Limits: small packages of the probe (a version conflict, a bin), a stand-in for vite, since the public Workbench opens Vite
projects only; no workspaces, no peers; one run of each way. `npm` is rifty's (no `npmImageUrl`); with the original npm in its place
not run.

## What replaces it

An open replaces the tree where the install record is gone, and a `mkdir` of `node_modules` by a program drops it
(both measured in `refused-rename-onto-tree-drops-record.md`). That it is pnpm's `mkdir` was traced on Node only.

## Beside it

Dedup: `pnpm-tree` in titles and `code:` of this store, none; `docs/process/traps.md`, `docs/adr/README.md` §Declined
concepts (searched: pnpm, open, tree), none.

## Next

The question of `scripted-package-taken-away-without-a-host.md`, "The question above it"; its table has this as a row.
