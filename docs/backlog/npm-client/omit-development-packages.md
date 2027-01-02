---
area: npm-client
status: draft
title: Development packages are installed whatever NODE_ENV and omit say
created: 2026-12-24
why: npm leaves development packages out under `NODE_ENV=production` or `omit=dev`; rifty installs them and does not say so
user_story: As a developer who runs `NODE_ENV=production npm ci` before a start, I want the tree npm gives, but today rifty installs the development packages too
sources: [docs/public/compat/package-tooling.md]
code: [packages/workbench/src/glue/npm-config.ts, packages/npm-client/src/installer.ts]
---

## Context

Oracle: npm 11.21.3. `NODE_ENV=production npm config get omit` prints `dev`; `npm_config_omit=dev` the
same. The packages only `devDependencies` lead to stay in the lock and are not in `node_modules`, their
scripts do not run.

rifty: `npm install`, `npm ci` and `npm uninstall` refuse `omit` (and `production`, `only`,
`optional=false`) by name, from a flag, `npm_config_*` or an `.npmrc`
(`tests/integration/npm-install-settings.parity.test.ts`). Still without a word: `NODE_ENV=production`,
whose `omit` default the bundled npm config does not take, and `omit` where an opened project or
no-COI `toolchain.install` installs, which refuse nothing.

npm works `omit` out before it checks the values, rifty after. `npm install` of `plain`, a development `dev` and an
optional `opt`, lines of one `.npmrc`, `npm_config_audit` unset, both tiers; `main` a581a2550b, 2027-01-01, npm 11.21.3,
`pnpm exec tsx docs/backlog/npm-client/reference/omit-dev-node-env/probe.mts`, its second table:

| Settings | npm | rifty |
|---|---|---|
| `production=0` | `plain`, `opt` | all |
| `omit=dev`, `production=0` or `=undefined` | `plain`, `opt` | all |
| `omit=optional`, `optional=1` or `=foo` | `plain`, `dev` | all |
| `optional=0` or `=undefined` | all | refuses `optional` |
| `omit=dev`, `dev=0` or `also=devx` | all | refuses `omit` |
| `omit` or `include` `=null` or `=false` | all | exit 1, a TypeError |
| `omit=true`, `omit`, `[omit]`, `include=true` | exit 1 | exit 1, a TypeError |
| `[only]` | exit 1 | all |

With `scope=foo` or `location=user` beside them npm works it out again after the check: `production=0`, and
`omit=optional` with `optional=1`, leave all there, as rifty does; `optional=0` leaves `plain`, `dev`.

## Next

One setting, `omit`, in npm's precedence (flag, environment, `.npmrc`, `NODE_ENV`), applied where
optional packages that do not fit are left out of the disk and kept in the lock.

## Acceptance

- Parity rows for `npm ci` and `npm install` under `NODE_ENV=production`, `npm_config_omit=dev`,
  `omit=dev` in `.npmrc` and `--omit=dev`: lock, `node_modules`, npm's record and the scripts run are
  npm's; the refusal rows of `npm-install-settings.parity.test.ts` turn into these.
