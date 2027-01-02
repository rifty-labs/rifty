---
area: npm-client
status: draft
title: "Local `npx <name>` runs the project's own `bin` of that name, as npm does"
created: 2027-01-02
why: "npm runs the `bin` the project's `package.json` names; rifty runs a `node_modules/.bin` program of the same name instead, or refuses (`shell.npx.acquire`) where there is none"
user_story: As a developer of a CLI package, I want `npx my-cli` in its folder to run my own `bin`, but today rifty runs another program of that name or refuses
sources: ["PR #2180 review (D11)", "probe 2027-01-02: npm 11.21.3 (Node v24.16.0) beside rifty main bbd24cd9be, Shell with localNpxContext"]
code: [packages/shell/src/commands/npx.ts, packages/workbench/src/glue/npm-npx.ts]
---

## Context

Left by the review of #2180 (D11), the same on main. The project's `package.json` has `"bin": {"probe": "own.js"}`;
`node_modules/.bin/probe` is another program. `npx probe` in the project's folder:

| | npm 11.21.3 | rifty, without npm's image | rifty, with it |
|---|---|---|---|
| a project, `.bin/probe` beside | 0, runs `own.js` | 0, runs `.bin/probe` | the same |
| a project, no `.bin/probe` | 0, runs `own.js` | 1, `npx: Not implemented: shell.npx.acquire` | handed to the image (its answer not measured) |
| a workspace member (`ws/a`) with that `bin`, the root's `.bin/probe`; `workspace=a` or no setting | 0, runs `ws/a/own.js` | 0, runs the root's `.bin/probe` | the same |
| that member's `bin` of its own name (`npx a`), no `.bin/a` | 0, runs `own.js` | 1, `shell.npx.acquire` | handed to the image |

The first and third rows run another program, exit 0, silent. `npx.ts` (`resolveBin(name, cwd)`, line 159) looks in
the `.bin` directories upwards and in installed packages; the project's own `package.json` is not asked.

## Next

Red rows first beside npm 11.21.3: the four above, in `packages/workbench/src/glue/npm-npx.test.ts` or beside it.
What npm's `bin` path of the project means for `npm_package_*` and `PATH`: measure with the rows.
