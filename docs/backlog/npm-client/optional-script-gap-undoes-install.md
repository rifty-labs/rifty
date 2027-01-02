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

Audit D03, second half (the first: PR #2144). Beside npm 11.21.3 on Node v24.16.0, Chromium without COI. The gap is a `NotImplementedError` in an
install script, by `worker_threads.Worker`: with options Node refuses too, or with a Worker Node runs. In quotes: rows of the map (§Acceptance),
`form | first command | next ones`.

- npm: an optional package whose `install` fails in Node leaves ("optional, own, Node fails too"); one whose `preinstall`, `install` or `postinstall`
  passes stays ("optional, own", "…, preinstall", "…, postinstall"). Exit 0.
- rifty, a command of the shell (`npm install`, `npm install other`, `npm install --force`, `npm ci`, `npm uninstall blank`) that meets the gap: `failed`,
  `exitCode: null`, the gap; package.json, the lock and `node_modules` are as before it, after `npm ci` without `node_modules`
  ("optional, own | install" and "| ci"). The next `npm install` meets the gap again ("… | install").
- After an undone `npm install grows@2.0.0`, 2.0.0 having the gap, 1.0.0 stays and the next `npm install` ends 0 with it ("optional, a version with the
  gap").
- After an undone `npm install` or `npm ci`, `npm uninstall` of what has the gap gives npm's tree in each form but one: a command it shares with
  another package is there, in npm not ("a command of two packages, own"; ADR-0633).

By the code: `cutLineAtGap` (`no-coi-project-command.ts`) throws a `ShellCommandLifecycleError`, `runInstallScripts` gets it as a rejection of the
host, not as the script's exit, and `installer.ts` undoes the tree. A later `node` of that command is refused (`no-coi.nodeAfterLiveExit`).

**Not so**, 5 runs of each chain, the same each time, npm beside, `main` 4fa6782312 (5 and the other forms of 4: 1727b2566e). 1–3 and 5 end
0; in 1, 2 and 5 the stderr of the program's npm has neither `Not implemented` nor `npm error`.

| | Chain | npm | rifty |
|---|---|---|---|
| 1 | `bundles-gap` has in its tarball an optional package whose script has the gap. A program runs `spawn('npm', ['install'])` | the bundled one is there | it is gone, and **stays gone** after `npm install`, `npm install other`, `npm uninstall blank`, `npm install --ignore-scripts`, `npm install` again after that, `npm install --force`, all exit 0; the locks name it |
| 2 | `plain` and an optional package with the gap both have the command `plain`. A program's install, then `npm install --ignore-scripts` | `.bin/plain` is `plain`'s | it is the other package's, after one more `npm install` too |
| 3 | `builds` (required) writes `built.js` in its script; an optional package has the gap. `npm install` (undone), then `npm install --ignore-scripts` | `built.js` is there, from the first | it is not, after one more `npm install` neither: that runs no script again |
| 4 | an optional package's script fails in Node too, and first replaces `Error[Symbol.hasInstance]` so that it denies rifty's errors. `npm install; echo after > after` | 0, without the package | `failed` with the gap, but **nothing is undone**: the tree is npm's, and `after` is written |
| 5 | an optional package's script writes `built.js` only where there is no package-lock.json, then meets the gap. A program's install, then `npm install` | `built.js` is there, from the first | the package is back, `built.js` is not; the same after `npm install other`, `npm uninstall blank`, `npm install --ignore-scripts`, `npm install --force` |

- 1, "bundled optional, own | program": the child's npm gets the gap as the script's exit 1, so a script that passes in Node counts as failed; what
  follows is npm's own. Control, not in the map, 5 runs of each command of the row: with `process.exit(1)` in that script npm and rifty leave the same
  trees. `npm ci --ignore-scripts` brings the package back; `rm -rf node_modules; npm install` ends with the gap.
  With an archive of its own the package goes too, and the next `npm install` ends with the gap ("optional, own | program"). A project's `postinstall`
  that writes a fallback where the package is not there writes it, and it stays after `npm uninstall` of the package ("a project’s script that does
  without the package | program").
- 2, "a command of two packages, own | program": with `process.exit(1)` in the script rifty does the same, `launcher-of-a-failed-optional-claimant`.
- 3, "required, builds a file | install": `npm uninstall` of what has the gap, instead of `--ignore-scripts`, builds `built.js`.
- 4, `no-coi-gap-replaced-built-ins.spec.ts`; the cause: `shell/line-end-known-by-replaceable-built-ins`. Other forms, not in the map, 5 runs each:
  the script passes in Node: the package is gone, npm has it; the package is required: undone; an optional package's `node` script after it: that package is
  gone too; a required package's `node` script after it: undone.
- 5, "optional, builds where there is no lock, own | program"; the same where the script looks for a file another package's `postinstall` writes ("optional,
  builds where another has not run, own | program").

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

By the code: the shell empties a redirect's file before `node` is refused; the optional policy takes what is bundled in another's tarball with the
package; npm runs nothing again of an owner that did not change.

## Acceptance

The map, `tests/no-coi/no-coi-optional-script-gap-chains.spec.ts`: 37 forms of the project × 3 first commands × 14 next ones. Each row is npm's tree, a
declared difference with its paths, the gap with the tree as before, or a refusal. Blocking: 29 of the forms with two next commands, and a row for
each of 1, 2, 3 and 5. The full run is outside the gate, its command in the header. A change that lets the install go on runs it on `main`'s source and
on its own; both counts stay at 0: `main` has npm's tree and the change does not; `main` is loud and the change ends 0 over a tree that is not npm's.
Where `main` ends 0 over a tree that is not npm's, neither asks: the rows marked as different do.

The blocking part on the last source of PR #2279 (1 run) is red in four of the five cases of the table, 8 rows; the fourth case is in the full run
alone. Two declared differences are red there too, as they went: 3 above, and a version with the gap that is installed.

Not in the map, seen in the reviews of PR #2279; each a new row first:

- a program of the project after the install: `npm run build` that looks for the package (npm `native`, `main` fails, PR #2279 `fallback`);
- a script that makes a new file of the project, then `npm ci --ignore-scripts` (npm 0 with the file, `main` `EUSAGE`, PR #2279 0 without it);
- a `file:` directory that needs the package with the gap, a workspace, an alias, a peer, an owner with the gap itself and a package in its tarball;
- package.json or a lock changed or deleted between the commands; a script that swallows the refusal of a later `node` (`… || true`, a pipe);
- a script that runs npm itself; a Stop while the scripts run.

Nor a gap other than `worker_threads.Worker`.
