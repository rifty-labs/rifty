---
area: npm-client
status: draft
title: What npm run, npx and an install script start does not get the NODE_ENV=production npm sets for omit=dev
created: 2027-01-01
why: exit 0 and no word; a program that reads NODE_ENV takes its development mode where npm gives it production
user_story: As a developer with `omit=dev` in `.npmrc`, I want `npm run build` to give the script the environment npm gives it, but today NODE_ENV is not set
sources: [docs/backlog/npm-client/reference/omit-dev-node-env/probe.mts, docs/backlog/npm-client/reference/omit-dev-node-env/rows.parity.test.ts]
code: [packages/workbench/src/glue/npm-config/npm-config-loader.ts, packages/workbench/src/glue/npm-lifecycle.ts]
---

## Context

Audit D12, 2026-12-29, S4. Runs below: `main` a581a2550b, 2027-01-01, Node v24.16.0, Linux x64, npm 11.21.3, `pnpm exec
tsx docs/backlog/npm-client/reference/omit-dev-node-env/probe.mts`. The caller's `NODE_ENV` is `test`; the cell is the
script's. A setting is a line of the project's `.npmrc` unless it says otherwise. rifty gives `test` in every row, on both tiers.

| Settings, `npm run e` | npm |
|---|---|
| `omit=dev` of the project, the user or global, `npm_config_omit=dev`, `--omit=dev` | `production` |
| `production=true`, `production=0`, `only=prod` | `production` |
| none, `omit=optional`, `omit=null` | `test` |
| `omit=dev` with `include=dev`, `also=dev`, `dev=true` or `production=false` in the same file | `test` |
| `omit=dev` with `dev=0` or `also=devx` in the same file | `test` |
| `omit=dev`, `include=dev` of the user | `test` |
| `omit=dev` and `include=optional`, `include=dev` of the user | `production` |
| `omit=dev`, `--include=dev` | `production` |
| `production=true`, `--production=false` | `production` |
| `production=true`, `production=0` or `only=prod`, with `include=dev` and `scope=foo` | `production` |
| `production=true`, `include=dev`, `scope=@foo` | `test` |
| `omit=dev`, `include=dev`, `scope=foo` | `test` |
| `omit=true`, `[only]`, or `only[]=prod` beside `[only.0]` | exit 1 |

With `omit=dev` npm gives `production` also under `npm test`, `start`, `stop`, `restart` and `npx` of a local program;
under `npm install` when `npm_config_include=dev` puts the packages back. Under `npm install`, `npm_config_audit` unset,
the three of the `scope=foo` row give `production` with `location=user` in place of the `scope` too; `production=true`
under `npm run` does not.

npm's rule, by its code: `buildOmitList` of `@npmcli/config/lib/definitions/definitions.js` sets its own `NODE_ENV` at the
first source, from the weakest up, whose `omit` is left with `dev`; nothing unsets it. It runs before `validate`, and again
after npm sets a setting itself (`scope` in `lib/npm.js`, `audit` in `lib/arborist-cmd.js`).

Cause: `npm-config-loader.ts` gives `@npmcli/config` a `flatten` of its own, which copies values by name; npm's, which runs
`buildOmitList`, is not in the bundle. `npmCommandEnv` (`npm-lifecycle.ts`) sets no `NODE_ENV`.

`rows.parity.test.ts`: 21 of 38 red on `main`; the other 17 are where npm leaves `NODE_ENV` or exits 1. In no lane; how to
run it is in the file.

## Tried

Kept on the branch `t3/d12-kept-aside` (79ac2143ca), not merged: `buildOmitList` restated in rifty's code over the settings
npm's loader has read. Four review rounds; each version gave the audit's cases npm's `NODE_ENV`, and each of the last three
had an input where it was worse than `main`:

| Version | Input | npm | `main` | the attempt |
|---|---|---|---|---|
| 67433e66d4, the same reading for the refusal of an install | `optional=0`, `scope=foo`: `npm install` | leaves the optional package out | refuses `optional` | installs it, exit 0 |
| 9c9cafefff | `only[]=prod` beside `[only.0]`: `npm run`, `npm install`, `npm --version` | exit 1 | exit 0 | exit 1 |
| 79ac2143ca | `omit=dev`, `also[]='["dev"]'`: `npm run` | the caller's | the caller's | `production` |

Dedup: `npm-client/omit-development-packages` is what an install leaves out; `shell/npx-child-status` names `omit=dev` in
one line. No trap or declined concept names it (grep over `docs/backlog`, `docs/process/traps.md`, `docs/adr/README.md`).

## Next

Owner npm-client. Trigger: a project whose build reads `NODE_ENV` and whose settings leave `dev` out.
