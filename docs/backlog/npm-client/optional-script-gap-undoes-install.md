---
area: npm-client
status: draft
title: Without COI a gap in a package's install script undoes the shell's install; in an install a program starts, and after an undone one, packages and files go missing with exit 0
created: 2027-01-02
why: npm completes these installs; rifty ends `failed` with nothing installed, or ends 0 without an optional package, its command or a file a script builds, and the next `npm install` does not mend it
user_story: As a developer whose dependency has an optional package that starts a Worker when installed, I want `npm install` to finish, but without COI it ends `failed` and nothing is installed until I find `--ignore-scripts`, which then leaves another package without the file its script builds
sources: [docs/public/compat/package-tooling.md, docs/backlog/npm-client/launcher-of-a-failed-optional-claimant.md, docs/backlog/shell/line-end-known-by-replaceable-built-ins.md, PR #2345]
code: [packages/workbench/src/workers/no-coi-project-command.ts, packages/npm-client/src/install-scripts.ts, packages/npm-client/src/installer.ts, packages/shell/src/fds.ts]
---

## Context

npm 11.21.3 on Node v24.16.0 beside the no-COI SDK sandbox in Chromium, one local registry, the tree, the
lock and the contents behind `.bin` compared after the last command. 5 runs of each chain, the same each time; "1 run" where it says so. `main`:
4fa6782312 for the tables' 1–4, 1727b2566e for 5 and for what is said "to" the cases beyond them; the 1 runs from 3b44a6bb6e to 1727b2566e.

The gap is a `NotImplementedError` in an install script, by `worker_threads.Worker`:

```js
new (require('node:worker_threads').Worker)('process.exit(0)', { eval: true }); // PASSES: in Node exit 0
new (require('node:worker_threads').Worker)('./w.js', { execArgv: ['--invalid-option'] }); // FAILS: in Node exit 1
```

"The shell" is `project.run('npm install')`; "a program" is `project.run('node run.js')`, `run.js` being `require('node:child_process').spawn('npm',
['install'], { stdio: 'inherit' })`.

**The shell's command meets the gap.** An optional package, script PASSES or FAILS, `npm install`: npm ends 0, with the package where the script passes,
without it where it fails. rifty ends `failed`, `exitCode: null`, with the gap; no `node_modules`, no lock. 1 run each: the same with the gap in
`preinstall` and in `postinstall`, in a required package, in a `file:` directory; after `npm ci`, where a `node_modules` that was there is gone; after
`npm install other`, `npm install --force` and `npm uninstall blank` following an undone install; `npm install` again meets the gap again. After
`npm install grows@1.0.0`, then an undone `npm install grows@2.0.0` (its script PASSES), 1.0.0 is there, in package.json too, and `npm install` ends 0
with it (1 run; npm has 2.0.0).

What a script wrote before the gap is not put back: one that adds a field to the project's package.json leaves it there, one that makes a directory
`package-lock.json` leaves that.

**Exit 0, and not npm's tree:**

| | Project | Commands | npm | rifty |
|---|---|---|---|---|
| 1 | `bundles-gap`, required, has in its tarball (`bundleDependencies`) `inner`, which it asks for as **optional**; `inner`'s `install` PASSES. No other package has the gap | a program's install; then one of: `npm install`, `npm install other`, `npm uninstall blank`, `npm install --ignore-scripts`, that and `npm install`, `npm install --force` | `inner` is there | `inner` is not there, after the program's install and after each of these |
| 2 | `plain`, required, and `zz-command-gap`, optional, have the command `plain`; the second's `install` PASSES | a program's install; `npm install --ignore-scripts`; and one more `npm install` | `.bin/plain` is `plain`'s | `.bin/plain` is `zz-command-gap`'s, after each of the two |
| 3 | `builds`, required, writes `built.js` in `install`; another package, optional, has the gap | `npm install` of the shell, undone; `npm install --ignore-scripts`; and one more `npm install` | `built.js` is there | `built.js` is not there, after each of the two |
| 5 | an optional package writes `built.js` in `install` only where the project has no package-lock.json, then PASSES | a program's install; then one of: `npm install`, `npm install other`, `npm uninstall blank`, `npm install --ignore-scripts`, `npm install --force` | the package and `built.js` are there | the package is there, `built.js` is not |

**The command ends `failed`, and nothing is undone:**

| | Project | Commands | npm | rifty |
|---|---|---|---|---|
| 4 | the one package with a script is optional, its `install` first runs `Object.defineProperty(Error, Symbol.hasInstance, { configurable: true, value(error) { return this === Error && Error.isError(error); } })`, then FAILS | `npm install; echo after > after` | 0, without the package, `after` written | `failed`, the gap; the tree is npm's, `after` is written |

To 1:

- npm does the same when the script really fails: with `process.exit(1)` in `inner`'s script npm and rifty leave the same trees after each of these
  commands. rifty's difference is that the gap counts as the script's failure, where in Node the script passes.
- `inner` asked for as a **required** dependency of an optional `bundles-needed-gap`: after the program's install both are gone, and the next `npm install`
  is loud, `failed` with the gap; after `npm install --ignore-scripts` the tree is npm's.
- Another optional package has the gap too: the next `npm install` is loud; after `npm install --ignore-scripts` `inner` is still not there, exit 0.
- `rm -rf node_modules; npm install` is loud. `npm ci --ignore-scripts` after the program's install gives npm's tree (2 runs).

To 2:

- By the order of the names: with `aa-command-gap` for `zz-command-gap` npm gives the command to it too, and after `npm install --ignore-scripts` the trees
  are the same. After the program's install alone `.bin/plain` is not there in rifty, in npm it is.
- With `process.exit(1)` in the script rifty answers as with the gap: `launcher-of-a-failed-optional-claimant`.

To 3:

- `npm uninstall` of the package with the gap, instead of `--ignore-scripts`, builds `built.js`. It does not mend what went between the two packages, exit
  0: `copy`, required, runs `cat ../native/dist.js > output.js || echo fallback > output.js` in `postinstall`, `native`, optional, writes `dist.js` and
  PASSES; `npm install`, `npm uninstall native`: `output.js` is `native`'s in npm, `fallback` in rifty. `writes`, optional, writes `../blank/touched` and
  PASSES; `npm install`, `npm uninstall writes`: the file is there in npm, not in rifty, after one more `npm install` neither.

To 4, the same replacement in other projects, `npm install; echo after > after`:

- the script PASSES: the package is not there, npm has it;
- the script PASSES and the package is required: undone;
- another optional package has a script with `node`: that package is not there either, npm has it;
- a required package has a `postinstall` with `node`: undone.

To 5: the same where the script looks for `../plain/ready`, which another package writes in `postinstall`, in place of the lock.

4: `shell/line-end-known-by-replaceable-built-ins`.

## Reproduction

Not on `main`: PR #2345, closed, at e1e385e020, `tests/no-coi/no-coi-optional-script-gap-chains.spec.ts` has 1, 2, 3 and 5 as chains, both sides, `no-coi-gap-replaced-built-ins.spec.ts` has 4.
