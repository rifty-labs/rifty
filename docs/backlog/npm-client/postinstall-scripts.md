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
| settings from `.npmrc` and flags | `npm_config_<name>` of each one that is not the default | `registry`, `ignore-scripts`, `loglevel`, the peer settings and `force` alone |
| `allow-scripts` in `.npmrc` | as `allowScripts` | not read |
| `ensure`, `toolchain.install` | — | no script host: a package with a script is refused by name, one bundled in a tarball passes in silence: `bundled-install-scripts-without-a-host.md` |
| the project's `predependencies`, `dependencies`, `postdependencies` | run when an install changed the tree, before `preinstall` | not run, by `install`, `ci` or `uninstall` |
| `npm rebuild` | runs the scripts again | refused |
| a package's script installs elsewhere with an emptied environment | installs | waits for the outer install, until Ctrl+C: `npm_package_optional` tells whose it is |
| package.json while the scripts of `npm install x` run | without `x` | has `x`, as `*` when no range was given |
| an optional package failed in `preinstall`, and another has the same command | the other's command is linked | the command goes |
| an optional package failed in `preinstall`, `install` or `postinstall`, another has the same command and the launcher is the other's, both at the top level (PR #2279, 2027-01-01; `tests/no-coi/no-coi-optional-script-gap.spec.ts` has `install`; the row above, of 2026-12-24, did not come out with such two) | the command goes | stays the other's |
| without COI: a program starts the install (`child_process.spawn('npm', …)`), an optional package's script reaches a gap where Node passes (the same spec, `started by a program`) | the package stays | it leaves, npm exits 0, no word of the gap; before PR #2279 too. The same where the script's program starts the one with the gap and the script fails with it (with a Service Worker: no program starts another without one) |
| an optional package fails in `preinstall`, another has the same command and the launcher would be the failed one's (PR #2279, 2027-01-01) | an empty `node_modules/.bin` stays | none |
| without COI: after a gap rifty's installer fails with a thrown string or an object without `message` (a script replaced `JSON.stringify`; PR #2279, 2027-01-01) | the lock is written, npm has its own realm | `npm: undefined` for the reason; the gap is the command's end all the same |
| without COI: the project's own script runs an `npm install` elsewhere that meets a gap in an optional package's script, or after a gap loses such a package to `no-coi.nodeAfterLiveExit` (the same spec, `the project’s own script whose install`) | the script goes on | it stops there, stderr is empty: only the command's `failed` with the gap tells |
| `node_modules` without `.package-lock.json`, the lock in place | no script runs again | they run again |
| packages without a decision in `allowScripts` | warned of after the project's scripts | before them |
| a `bin` file that `install` or `postinstall` creates | no command, exit 0 | `ENOENT`, exit 1, as before this work |
| the project's `predependencies`/`dependencies`/`postdependencies` | run when the tree changed | not run |
| a signal while an install writes files, before its first script or with none | the step ends, undone, `npm error signal`, status 1 | status 143, undone only when packages have scripts |
| a signal while a package's script runs, without COI; `SIGHUP` or `SIGQUIT` to the npm a program started | the scripts end, `npm error signal <name>`, status 1 | the script and npm end at once by the signal; undone |
| a job that is more than `npm install` (`npm run x &`, `( … ) &`, `npm install x && y &`, `npm install x \| cat &`, a function), then `kill %1` | npm's report too | without the report |
| `node …/npm-cli.js install x &`, then `kill %1`: the job is a program | the script gets the signal too, a failed script is reported, status 1 | npm alone gets it: the scripts run on, then `npm error signal SIGTERM`, status 1 |
| Ctrl+C while a package's script runs, the install inside `npm run` or `sh -c` | npm's report (`npm error signal SIGINT`) | no report: the script was the line's last program, and `runInstallScripts` meets the abort before the script's failure. The line's end and the undoing are npm's |
| Ctrl+C over a program whose npm runs a package's script | the script's `sh` gets it too: the line ends, a failed script is reported | npm and the script's program get it, the `sh` does not: a line in a command of the shell and the next scripts run on, then `npm error signal SIGINT`, status 1. `sleep 30`: the terminal waits 32 s; before #1538 it ended at once (1.7 s), without the report. Way out: a second Ctrl+C ends all at once |
| `kill $!` of `npm install x &`: npm alone gets it | the script hears nothing and runs on, then `npm error signal SIGTERM`, status 1 | as `kill %1`: the script gets it, a failed script is reported, status 1 |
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
