---
area: npm-client
status: draft
title: "Local `npx` in a directory `workspaces` names and a later negation takes out again runs as a member"
created: 2026-12-31
why: npm runs the program as the directory's own project; rifty gives it the root's variables, and with a `workspace` setting in the root's `.npmrc` refuses
user_story: As a developer whose `workspaces` take a directory out again, I want `npx <bin>` there to run as npm runs it, but today it gets the root's package name, or is refused by name
sources: ["PR #2180 review (D11)"]
code: [packages/workbench/src/glue/npm-npx.ts, packages/workbench/src/glue/npm-scripts.ts]
---

## Context

Root `package.json` `"workspaces": ["ws/*","!ws/a*","!ws/a","ws/a"]`, members `ws/a` (`"name":"a"`) and `ws/b`,
`node_modules/.bin/probe` prints its cwd and `npm_package_name`; `npx probe` from `ws/a`. Measured 2026-12-31
beside npm 11.21.3 (Node v24.16.0), rifty's Shell with `localNpxContext`:

| | npm 11.21.3 | main (057bce7d49), without npm's image | main, with the image | before #2180 (ec4fd0d742) |
|---|---|---|---|---|
| `workspace=a` in the root's `.npmrc` | exit 0, cwd `ws/a`, `npm_package_name=a` | exit 1, `npx: Not implemented: npm.exec.workspace` | handed to npm's image | exit 0, `npm_package_name=root` |
| no setting | exit 0, cwd `ws/a`, `npm_package_name=a` | exit 0, cwd `ws/a`, `npm_package_name=root` | as without | as main |

npm leaves `ws/a` out of its workspaces (the review's reading of `map-workspaces`: the later `ws/a` lifts
only the first of the two negations; not traced here): `npm prefix` there is `ws/a` (with
`"workspaces": ["ws/*"]` it is the root), a project of its own, and the root's `.npmrc` is not its. rifty
takes `ws/a` for a member, gives it the root's variables and reads the root's `workspace=a`.

## Next

Red first: the two rows in `packages/workbench/src/glue/npm-npx.test.ts` beside npm 11.21.3.
