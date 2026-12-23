---
area: npm-client
status: draft
title: What install scripts of packages still miss
created: 2026-06-08
why: packages' and projects' install scripts run (ADR-0649); some of what npm gives them, or what they start, is not there
user_story: As a developer whose project has `prepare` with husky, I want `npm install` to finish, but today husky's `spawnSync('git')` throws and the install exits 1
sources: [docs/adr/npm-client/0649-install-scripts-run-inside-the-install-as-npm-runs-them.md]
code: [packages/npm-client/src/install-scripts.ts, packages/workbench/src/glue/npm-lifecycle.ts, packages/workbench/src/glue/npm-install-scripts.ts]
---

## Context

Oracle: npm 11.21.3, Node 24.16.0, 2026-12-23.

| Gap | npm | rifty |
|---|---|---|
| husky 9 `prepare` | writes `.husky/_`, sets `core.hooksPath` | `NotImplementedError('child_process.spawn.shell-command')`: `git` is a command of the shell, not a program. Not npm-client's: the process owner's |
| `2>&1`, `>&2`, `2>/dev/null` in a script | work | `shell.fd-redirect` stops the install: `shell/fd-redirects` (PR #1014) |
| settings from `.npmrc` and flags | `npm_config_<name>` of each one that is not the default | `npm_config_registry`, `npm_config_ignore_scripts` and `npm_config_loglevel` alone |
| `allow-scripts` in `.npmrc` | as `allowScripts` | not read |
| `ensure`, `toolchain.install` | — | no script host: a package with a script is refused by name |
| `npm rebuild` | runs the scripts again | refused |

## Next

`toolchain.install`: give it the script host of its tier, or keep the refusal; decide with the SDK's
owner. The settings: when a real script is found that reads one.

## Acceptance

- `npm install` of a project with `prepare: husky` in a git repository exits 0; `.husky/_` and
  `core.hooksPath` are npm's. On after `git` is a program (#1210 and the synchronous launch).
- A package whose script has `2>&1` and `2>/dev/null` installs as with npm. On after #1014.
