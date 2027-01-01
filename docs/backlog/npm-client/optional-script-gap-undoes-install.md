---
area: npm-client
status: draft
title: Without COI a gap in an optional package's install script undoes the whole install
created: 2027-01-02
why: npm drops an optional package whose script fails and completes the install; where a rifty gap stops the script nothing is installed, the required packages and the lock included
user_story: As a developer whose dependency has an optional package that starts a Worker when installed, I want `npm install` to finish without it, but without COI it ends `failed` and nothing is installed until I find `--ignore-scripts`
sources: [docs/public/compat/package-tooling.md, PR #2279]
code: [packages/workbench/src/workers/no-coi-project-command.ts, packages/npm-client/src/install-scripts.ts, packages/npm-client/src/installer.ts, packages/shell/src/fds.ts, tests/no-coi/no-coi-optional-script-gap-chains.spec.ts]
---

## Context

Audit D03, second half (the first: PR #2144). npm 11.21.3 on Node v24.16.0: an optional package whose `preinstall`, `install` or `postinstall`
fails leaves, the install completes, exit 0. rifty without COI, `main` ed02364895, Chromium: a declared gap in that script
(`NotImplementedError`; measured with `worker_threads.Worker`) ends the command `failed`, `exitCode: null`, with the gap, and the
install is undone. Loud, and nothing is lost: each later command starts from npm's tree or from none.

Where: `cutLineAtGap` (`no-coi-project-command.ts`) throws a `ShellCommandLifecycleError`, `runInstallScripts` gets it as a rejection of the
host, not as the script's exit, and `installer.ts` undoes the tree. The realm that met the gap runs no further `node`
(`no-coi.nodeAfterLiveExit`).

## Tried

PR #2279, closed, last head `b07fd1e156`. Three approaches, each measured against npm and `main`:

1. The gap is the script's failure, npm goes on; the command still ends with the gap. One command a row (504 rows) was clean. Chains were not:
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

The second and third also where the package has no gap and its `node` is refused after another's. Both reviewers of the last round found
them apart from each other.

Cause of all: after the gap the install goes on in a state `main` is never in, some scripts run and some refused, and every later command stands
on it. The shell empties a redirect's file before `node` is refused; the optional policy takes more than the package, what is bundled in
another's tarball too; npm runs nothing again of an owner that did not change. One condition does not close that.

## Acceptance

`tests/no-coi/no-coi-optional-script-gap-chains.spec.ts` has the forms of the earlier rounds and the cases above but the fourth (a script that asks for
the lock: `--ignore-scripts` after it is not npm's tree on `main` either): a form of the package × the first command × the next ones. It is green
on `main` as it is now, and on the last source of PR #2279 its blocking part, a minute, is red in each of the other four. A change that lets the install go on starts from it, not from one command a row: in its full
run against `main` both stay at 0: `main` has npm's tree and the change does not; `main` is loud and the change ends 0 over a tree that is not
npm's. A new form of the state before the first command (a file a script writes, a name two packages share) is a new row first.
