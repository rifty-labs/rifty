---
area: npm-client
status: draft
title: "npm workspaces: `npm install <package> -w a` and `npm install` in a member's directory are refused"
created: 2026-12-27
why: "In a monorepo a package is added to one member: `npm install zod -w apps/web`, or `cd apps/web && npm install zod`. Both stop before anything is written; only the root installs"
user_story: As a developer with an npm monorepo, I want to add a package to one of its members, but today I have to edit its `package.json` and run `npm install` at the root
sources: [docs/public/compat/package-tooling.md, "ecosystem survey 2026-12-26 at d6eca04747, Chromium COI Workbench, playground npm mode `fallback`", "PR #2180 review (D11)"]
code: [packages/workbench/src/glue/npm-scripts.ts, packages/npm-client/src/ideal-tree.ts]
---

## Context

At the root all works (2026-12-29): scripts, `npm install`, `npm ci`, `npm uninstall`.

| In a monorepo | Node v24.16.0, npm 11.21.3 | rifty |
|---|---|---|
| `cd packages/a && npm install zod` | saved in `packages/a/package.json`, tree and lock at the root | `Not implemented: npm.workspaces`, exit 1 |
| `npm install zod -w packages/a` | the same | the flag is refused, exit 1 |

In mode `fallback` `install` is rifty's, the npm image does not take over. Arborist takes the names of members as
`workspaces` of `buildIdealTree`.

Not known: what stops `npx turbo run build` (a native binary), `npx lerna run build`, `npx nx run-many -t build`.
In a pnpm workspace `npx -y pnpm@11 install` (11.29.1) works, but its scripts (`-r build`, `--filter web start`)
stop at `trap` in sh (`shell/missing-posix-builtins`).

Rare differences of `npm run`, none seen in a project: `workspace`, `workspaces`, `include-workspace-root` set in `.npmrc` or
`npm_config_*` are refused (`npm.run.*`, `npm.install.*`), npm's image could answer them; `if-present` set there is not read; a directory without `package.json` and a package
inside `node_modules` count as members under a wide pattern (`packages/**`); two members of one name, a sibling's broken
`package.json` and the root's `devEngines` stop npm and do not stop rifty.

The same as flags, in a member (2027-01-02, npm 11.21.3, rifty main `bbd24cd9be`; left by the review of #2180):
`npm run s --no-workspaces` or `--workspaces=false` runs the member's `s` once, 0; rifty refuses, 1
(`npm.run.workspaces`). `otherPackages` (`npm-scripts.ts:358`) takes the flag for the setting, which npm refuses there
too (`npm_config_workspaces=false`: 1, `Cannot use --no-workspaces and --workspace at the same time`).
`npm install --no-workspaces` there installs the member as a project of its own (its own `package-lock.json`), 0;
rifty refuses an install in a member (above).

`npm install a@^3` of a member 1.0.0 saves `^1.0.0` in npm, `^3` in rifty; a registry package that depends on a member's name has
rifty ask the registry for it. `workspaces=false` in `.npmrc` leaves the members out in npm, rifty installs them too; `npm install ./packages/a` saves `^1.0.0` in npm,
`file:packages/a` in rifty. A member's script that fails at `npm ci`: npm leaves the members' links in `node_modules`, rifty nothing.

Dedup: compat ⚠️ row "npm workspaces", no item. No match in traps or §Declined concepts.
