---
area: npm-client
status: draft
title: What install scripts of packages still miss
created: 2026-06-08
why: packages' and projects' install scripts run (ADR-0649); some of what npm gives them, or what they start, is not there
user_story: As a developer whose project has `prepare` with husky, I want `npm install` to finish without COI too, but there husky's `spawnSync('git')` throws and the install exits 1
sources: [docs/adr/npm-client/0649-install-scripts-run-inside-the-install-as-npm-runs-them.md]
code: [packages/npm-client/src/install-scripts.ts, packages/workbench/src/glue/npm-lifecycle.ts, packages/workbench/src/glue/npm-install-scripts.ts]
---

## Context

Oracle: npm 11.21.3, Node 24.16.0, 2026-12-23.

| Gap | npm | rifty |
|---|---|---|
| husky 9 `prepare` without COI | writes `.husky/_`, sets `core.hooksPath` | refused: no synchronous start of a command there (compat process.md). With COI as npm |
| settings from `.npmrc` and flags | `npm_config_<name>` of each one that is not the default | `npm_config_registry`, `npm_config_ignore_scripts` and `npm_config_loglevel` alone |
| `allow-scripts` in `.npmrc` | as `allowScripts` | not read |
| `ensure`, `toolchain.install` | — | no script host: a package with a script is refused by name |
| the project's `predependencies`, `dependencies`, `postdependencies` | run when an install changed the tree, before `preinstall` | not run, by `install`, `ci` or `uninstall` |
| `npm rebuild` | runs the scripts again | refused |
| a package's script installs elsewhere with an emptied environment | installs | waits for the outer install, until Ctrl+C: `npm_package_optional` tells whose it is |
| package.json while the scripts of `npm install x` run | without `x` | has `x`, as `*` when no range was given |
| an optional package failed in `preinstall`, and another has the same command | the other's command is linked | the command goes |
| `node_modules` without `.package-lock.json`, the lock in place | no script runs again | they run again |
| packages without a decision in `allowScripts` | warned of after the project's scripts | before them |
| a `bin` file that `install` or `postinstall` creates | no command, exit 0 | `ENOENT`, exit 1, as before this work |
| the project's `predependencies`/`dependencies`/`postdependencies` | run when the tree changed | not run |
| `npm install x &`, then `kill %1` while a package's script runs | `npm error signal SIGTERM`, status 1 | no report, status 143; undone as with npm |
| Ctrl+C while a package's script runs, the install inside `npm run` or `sh -c` | npm's report (`npm error signal SIGINT`) | `npm: install failed: signal is aborted without reason`: the script was the line's last program, and `runInstallScripts` meets the abort before the script's failure. The line's end and the undoing are npm's |
| the same, the install started by a program | the script gets SIGINT alone, may finish after it; npm waits, reports, exits 1 | SIGTERM follows the SIGINT (`npm-install-route.ts` stops the install), 2 s to end; no report, npm ends by SIGINT |
| SIGINT or SIGTERM to that npm alone | the script runs on to its end, then `npm error process terminated`, status 1 | SIGTERM to the script, npm ends by the signal |
| scripts of an install a program starts, without COI | below that npm in the process tree | children of the owner: `npm-install-route.ts` gets no pid there |
| `process.ppid` of a script, with COI | npm's `sh`: a signal there ends that `sh` alone | npm, a script line's `sh` is not a process: a signal there ends the install |
| the tab closes while a script runs | — | `node_modules/.<name>-<hash>` of a replaced package stays; of `npm install x` also `x`, as `*`, in package.json |

A client older than this one installs such a package without its scripts and says nothing once Eddy
serves it: release the client first.

## Next

`toolchain.install`: give it the script host of its tier, or keep the refusal; decide with the SDK's
owner. The settings: when a real script is found that reads one.

## Acceptance

- `npm install` of a project with `prepare: husky` in a git repository exits 0; `.husky/_` and
  `core.hooksPath` are npm's (with COI: checked 2026-12-24 with husky 9.1.7).
