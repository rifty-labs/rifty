---
area: npm-client
status: draft
title: Without COI a gap in a package's install script undoes the install, and in an install a program starts a package goes without a word
created: 2027-01-02
why: npm completes the install, an optional package with it or without it; rifty ends `failed` with nothing installed, or, where a program started npm, ends 0 without the package, and later installs do not bring a bundled one back
user_story: As a developer whose dependency has an optional package that starts a Worker when installed, I want `npm install` to finish, but without COI it ends `failed` and nothing is installed until I find `--ignore-scripts`, which builds nothing of the other packages either
sources: [docs/public/compat/package-tooling.md, docs/backlog/npm-client/launcher-of-a-failed-optional-claimant.md, docs/backlog/shell/line-end-known-by-replaceable-built-ins.md, PR #2279, PR #2345]
code: [packages/workbench/src/workers/no-coi-project-command.ts, packages/npm-client/src/install-scripts.ts, packages/npm-client/src/installer.ts, packages/shell/src/fds.ts, tests/no-coi/no-coi-optional-script-gap-chains.spec.ts, tests/no-coi/no-coi-gap-replaced-built-ins.spec.ts]
---

## Context

Audit D03, second half (the first: PR #2144). npm 11.21.3 on Node v24.16.0: an optional package whose `preinstall`, `install` or `postinstall`
fails leaves, one whose script passes stays; the install completes, exit 0. The gap is a `NotImplementedError` in that script, measured with
`worker_threads.Worker`: with options Node refuses too, and with a Worker Node runs.

**A command of the shell that installs** (`npm install`, `npm ci`, `npm uninstall` of another package), rifty without COI, Chromium: `failed`, `exitCode: null`, the gap; package.json, the lock and
`node_modules` are as before the command (after `npm ci` no `node_modules`). What scripts wrote elsewhere in the project stays. The next install
meets the gap again; after an undone `npm install x@2.0.0` the one that stays is 1.0.0, and later installs end 0 with it. With `npm uninstall` of what
has the gap the tree is npm's, but for a command it shares with another package (ADR-0633).

Where: `cutLineAtGap` (`no-coi-project-command.ts`) throws a `ShellCommandLifecycleError`, `runInstallScripts` gets it as a rejection of the
host, not as the script's exit, and `installer.ts` undoes the tree. The realm that met the gap runs no further `node`
(`no-coi.nodeAfterLiveExit`).

**Not so**, 5 runs of each chain, the same each time, npm beside, `main` 4fa6782312 (5 and the other forms of 4: 1727b2566e). 1–3 and 5 are
silent: exit 0, and no output says what is missing.

| | Chain | npm | rifty |
|---|---|---|---|
| 1 | `bundles-gap` has in its tarball an optional package whose script has the gap. A program runs `spawn('npm', ['install'])` | the bundled one is there | it is gone, and **stays gone** after `npm install`, `npm install other`, `npm uninstall blank`, `npm install --ignore-scripts`, `npm install` again after that, `npm install --force`, all exit 0; the locks name it |
| 2 | `plain` and an optional package with the gap both have the command `plain`. A program's install, then `npm install --ignore-scripts` | `.bin/plain` is `plain`'s | it is the other package's, after one more `npm install` too |
| 3 | `builds` (required) writes `built.js` in its script; an optional package has the gap. `npm install` (undone), then `npm install --ignore-scripts` | `built.js` is there, from the first | it is not, after one more `npm install` neither: that runs no script again |
| 4 | an optional package's script fails in Node too, and first replaces `Error[Symbol.hasInstance]` so that it denies rifty's errors. `npm install; echo after > after` | 0, without the package | `failed` with the gap, but **nothing is undone**: the tree is npm's, and `after` is written |
| 5 | an optional package's script writes `built.js` only where there is no package-lock.json, then meets the gap. A program's install, then `npm install` | `built.js` is there, from the first | the package is back, `built.js` is not; the same after `npm install other`, `npm uninstall blank`, `npm install --ignore-scripts`, `npm install --force` |

- 1: npm does the same with an optional package whose script fails: with `process.exit(1)` in that script npm and rifty leave the same trees, after
  each of these commands. The difference is one: the child's npm gets the gap as the script's exit 1, so a script that passes in Node counts as failed.
  A package with an archive of its own goes the same way, but the next `npm install` of the shell meets the gap, loud, unless its script
  no longer comes to it: 5. A project's script that runs after sees the tree without the package: what it writes then stays, after `npm uninstall` of
  the package too. What brings a bundled one back: `npm ci --ignore-scripts`; `npm install` without `node_modules` ends with the gap.
- 2: with `process.exit(1)` in the script rifty answers the same: `launcher-of-a-failed-optional-claimant`.
- 3: `npm uninstall` of what has the gap, instead of `--ignore-scripts`, builds `built.js`; after `--ignore-scripts` it takes an empty `node_modules` besides.
- 4: the gap is the script's failure in the shell too, as in 1. Where Node passes the script the package is gone and npm has it; of a required package the
  install is undone; after it another package's script with `node` is refused, an optional one goes, a required one undoes the install
  (5 runs each). `shell/line-end-known-by-replaceable-built-ins`.
- 5: any file the first install left does for the lock, one another package's `postinstall` writes too.

On the last source of PR #2279 (1 run): 1, 2 and 4 as on `main`, 3 as npm.

## Tried

PR #2279, closed, last head `b07fd1e156`. Three approaches, each measured against npm and `main`:

1. The gap is the script's failure, npm goes on; the command still ends with the gap. One command a row (504 rows) did not show what chains did:
   an optional package in another's tarball was gone without a word from the second `npm install` on.
2. The same, that silence declared. It was wider than declared: after `npm uninstall` of the package with the gap, a bundled package with no gap
   of its own stayed away, `exited 0`, where `main` has npm's tree.
3. The install undone, as on `main`, for a package with no archive of its own (bundled, a linked directory). 792 rows of chains were clean. The last
   review found what they did not have:

| Case, the gap in an optional package | Commands | npm | `main` | PR #2279 |
|---|---|---|---|---|
| the project's `postinstall` is `node generate.js > generated.js`, the file is there | `npm install`; `npm uninstall` of it | 0, the file whole | as npm | `exited 0`, the file is **empty**, since the first command |
| its `.bin` command is a required package's too | `npm install`; `npm install --ignore-scripts` | 0, the required one's | as npm | `exited 0`, the command leads to the other; the next install keeps it |
| a bundled package needs one with an archive, and that one has the gap | `npm install` twice; `--ignore-scripts` | 0, both there | as npm | `exited 0`, the bundled one is gone, the locks name it |
| its script builds only where there is no lock yet | `npm install` twice | 0, built | `failed` twice | `exited 0`, there, not built |
| the project's `postinstall` is `echo … > building && node build.js && rm building` | `npm install`; `npm uninstall` of it | 0, no `building` | as npm | `exited 0`, `building` is left |

The second and third also where the package has no gap and its `node` is refused after another's.

Cause of all: after the gap the install goes on in a state an install of the shell is never in on `main`, some scripts run and some refused, and
every later command stands on it. The shell empties a redirect's file before `node` is refused; the optional policy takes more than the package, what
is bundled in another's tarball too; npm runs nothing again of an owner that did not change. One condition does not close that.

## Acceptance

`tests/no-coi/no-coi-optional-script-gap-chains.spec.ts`: a form of the package × the first command × the next ones. Each row is npm's tree, a
declared difference with its paths, the gap with the tree as before, or a refusal. The blocking part has the forms of the earlier rounds and a row
for each of 1–3 and 5 above (4: `no-coi-gap-replaced-built-ins.spec.ts`); the full run, outside the gate, has the five cases of the table in §Tried
and seven more forms. A change that lets the install go on starts from it, not from one command a row: in its full run against `main` both
stay at 0: `main` has npm's tree and the change does not; `main` is loud and the change ends 0 over a tree that is not npm's. Where `main`
ends 0 over a tree that is not npm's, neither asks: the rows marked as different do.

The blocking part on the last source of PR #2279 (1 run) is red in four of the five cases of the table, 8 rows; the fourth case is in the full run
alone. Two declared differences are red there too, as they went: 3 above, and a version with the gap that is installed.

Not in the map, each a new row first. Measured in the reviews of PR #2279:

- a program of the project after the install: `npm run build` that looks for the package (npm `native`, `main` fails, PR #2279 `fallback`);
- a script that makes a new file of the project, then `npm ci --ignore-scripts` (npm 0 with the file, `main` `EUSAGE`, PR #2279 0 without it);
- a `file:` directory that needs the package with the gap, a workspace, an alias, a peer, an owner with the gap itself and a package in its tarball;
- package.json or a lock changed or deleted between the commands; a script that swallows the refusal of a later `node` (`… || true`, a pipe);
- a script that runs npm itself; a Stop while the scripts run.

Nor: a gap other than `worker_threads.Worker`, and any new form of the state before the first command (a file a script writes, a name two packages
share).
