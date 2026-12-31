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
whose `omit` default the bundled npm config does not take, and the install of an opened project, which
refuses nothing.

## Next

One setting, `omit`, in npm's precedence (flag, environment, `.npmrc`, `NODE_ENV`), applied where
optional packages that do not fit are left out of the disk and kept in the lock.

## Acceptance

- Parity rows for `npm ci` and `npm install` under `NODE_ENV=production`, `npm_config_omit=dev`,
  `omit=dev` in `.npmrc` and `--omit=dev`: lock, `node_modules`, npm's record and the scripts run are
  npm's; the refusal rows of `npm-install-settings.parity.test.ts` turn into these.
