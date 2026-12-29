---
area: npm-client
status: draft
title: "npm workspaces are refused: `npm install`, `npm ci` and `npm run <script>` stop at the root"
created: 2026-12-27
why: "`npm install` and `npm run` stop at `npm.workspaces` in every project whose root declares `workspaces`: Turborepo, Nx and Lerna on npm, and any library with a `packages/` directory"
user_story: As a developer with an npm monorepo, I want `npm install` and `npm run build` to work as in Node, but today both stop at the root's `workspaces`
sources: [docs/public/compat/package-tooling.md, "ecosystem survey 2026-12-26 at d6eca04747, Chromium COI Workbench, playground npm mode `fallback`"]
code: [packages/workbench/src/glue/npm-scripts.ts, packages/npm-client/src/ideal-tree.ts]
---

## Context

Root `{"private":true,"workspaces":["packages/*","apps/*"],"scripts":{"build":"npm run build --workspaces --if-present"}}`,
`packages/a` (`@m/a`, depends on `is-odd`), `apps/web` (depends on `@m/a`).

| Command | Node v24.16.0, npm 11.21.3 | rifty |
|---|---|---|
| `npm install` | exit 0, `added 4 packages` | exit 1 |
| `npm run build` | exit 0, runs the script of each member | not reached |

```
npm: Not implemented: npm.workspaces (workspace-aware manifest, lockfile, and lifecycle routing is not implemented)
```

The same stop in a Turborepo project (`npx turbo run build`) and in one with Lerna and Nx
(`npx lerna run build`, `npx nx run-many -t build`); each exits 0 in Node. What stops them behind it is
not known; turbo is a native binary.

The npm image does not take over: in mode `fallback` `install` and `run` are rifty's.
In a pnpm workspace `npx -y pnpm@11 install` (11.29.1) works, but its scripts (`-r build`, `--filter web start`)
stop at `trap` in sh (`shell/missing-posix-builtins`).

A member is a link in `node_modules` and a `link: true` entry in the lock: the installer writes both, as for `file:`
(2026-12-29). Arborist reads the members with `glob`, which rifty's build of it leaves out (`generate-npm-arborist.mjs`).

Dedup: compat ❌ row "npm workspaces", no item. No match in traps or §Declined concepts.
