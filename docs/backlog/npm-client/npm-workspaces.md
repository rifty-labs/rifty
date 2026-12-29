---
area: npm-client
status: draft
title: "npm workspaces: `npm install`, `npm ci` and `npm uninstall` are refused at the root and in a member"
created: 2026-12-27
why: "`npm install` stops at `npm.workspaces` in every project whose root declares `workspaces`: MCP servers, apollo-server, gemini-cli, socket.io, Turborepo, Nx and Lerna on npm (17 of 44 npm projects read, 2026-12-29)"
user_story: As a developer with an npm monorepo, I want `npm install` to work as in Node, but today it stops at the root's `workspaces`
sources: [docs/public/compat/package-tooling.md, docs/backlog/npm-client/linked-package.md, "ecosystem survey 2026-12-26 at d6eca04747, Chromium COI Workbench, playground npm mode `fallback`"]
code: [packages/workbench/src/glue/npm-scripts.ts, packages/npm-client/src/ideal-tree.ts]
---

## Context

Root `{"private":true,"workspaces":["packages/*","apps/*"],"scripts":{"build":"npm run build --workspaces --if-present"}}`,
`packages/a` (`@m/a`, depends on `is-odd`), `apps/web` (depends on `@m/a`).

| Command | Node v24.16.0, npm 11.21.3 | rifty |
|---|---|---|
| `npm install` | exit 0, `added 4 packages` | exit 1 |
| `npm run build` | exit 0, runs the script of each member | the same, once the links are there |

```
npm: Not implemented: npm.workspaces (rifty installs no project with workspaces yet; their scripts run (npm run))
```

The same stop in a Turborepo project (`npx turbo run build`) and in one with Lerna and Nx
(`npx lerna run build`, `npx nx run-many -t build`); each exits 0 in Node. What stops them behind it is
not known; turbo is a native binary.

The npm image does not take over: in mode `fallback` `install` is rifty's. `npm run` with a flag of workspaces is
the image's, the rest of `npm run` rifty's (`tests/browser-unit/npm-workspaces.spec.ts`).
In a pnpm workspace `npx -y pnpm@11 install` (11.29.1) works, but its scripts (`-r build`, `--filter web start`)
stop at `trap` in sh (`shell/missing-posix-builtins`).

## Left, in order

1. `npm ci` and `npm install` at the root, over the links of `npm-client/linked-package`: Arborist finds the members
   with npm's `glob`, which `tools/publishing/generate-npm-arborist.mjs` leaves out (`npm's glob (glob) is not in rifty's
   npm`); `npm ci` also empties the members' `node_modules`; an opened project restores its packages.
   Accepted by MCP servers, apollo-server, gemini-cli, and a small fresh monorepo whole: `npm ci`,
   `npm run dev -w apps/web`, the page open.
2. `npm install <package> -w a`, and `npm install` from a member's directory.

Rare differences of `npm run`, none seen in a project: `workspace`, `workspaces`, `include-workspace-root` set in `.npmrc` or
`npm_config_*` are refused (`npm.run.*`, `npm.install.*`), npm's image could answer them; `if-present` set there is not read; a directory without `package.json` and a package
inside `node_modules` count as members under a wide pattern (`packages/**`); two members of one name, a sibling's broken
`package.json` and the root's `devEngines` stop npm and do not stop rifty.

A member is a link in `node_modules` and a `link: true` entry in the lock; the installer writes neither
(`npm-client/linked-package`).

Dedup: compat ❌ row "npm workspaces", no item. No match in traps or §Declined concepts.
