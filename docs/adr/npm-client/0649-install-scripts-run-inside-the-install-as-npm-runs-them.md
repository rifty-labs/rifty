# ADR 0649: Install scripts run inside the install, as npm runs them

Status: Accepted
Date: 2026-12

> TL;DR: `npm install` runs `preinstall`/`install`/`postinstall` of packages and the
> project's own scripts in npm 11.21.3's order and environment. The installer owns order, rollback
> and optional sets; the host only starts `sh -c`. During the scripts the package queue lets their
> own processes through.

## Context

Packages with an install script were refused by name: core-js, protobufjs, @nestjs/swagger, prisma,
`npm install -D jest` (`@parcel/watcher`), a project with `prepare: husky`. The original npm runs
them, at a price measured and refused in ADR-0650 (128 s against 6 s on Nest).

## Decision

- **Order, environment and failure are npm's** (reify, rebuild, run-script), taken from npm 11.21.3
  over a synthetic registry: one fixture, `tests/browser-unit/fixtures/npm-fallback/scripts.ts`, runs
  on Node and on every tier. By depth, then path; `preinstall` before the bins, `install`,
  `postinstall`; one at a time, where npm runs a wave in parallel. A required package's failure puts
  `node_modules` and the lock back and exits with the script's code; an optional one leaves, once all
  scripts have run, with what only it needs. A package goes aside together with its commands, to npm's
  `.name-<hash>`, in one list of moves that a failure takes back from the end
  (`tests/integration/npm-scripts-random.parity.test.ts`). `allowScripts`: a `false` is obeyed, the rest is npm's warning.
- **npm-client starts nothing.** `InstallOptions.scripts` (`InstallScriptHost`) runs one line,
  renames and removes a directory: a script may have installed a project there, whose install stamp
  only the host can drop. Without it a package that has scripts is refused by name, from a lock too.
- **`node_modules/.package-lock.json`** is npm's record of a finished tree. Every package it holds with
  the version and integrity to install, and whose files and commands are there, is not written or run
  again: what a script or patch-package changed in any package stays. It goes before the first change,
  so an interrupted install proves nothing. OPFS keeps no order between files, so after a reload it may
  be there without the packages: another session believes it only under an
  install stamp that says storage has the whole tree: a trusted one, or one a failed install leaves once
  the tree is back and stored. The first `npm install` of a session replaces any other tree whole
  (ADR-0635).
- **Script window.** The install holds the owner's package queue, and its scripts start processes,
  write, and install elsewhere through the same queue. While they run, these pass; a save, a project
  switch and other installs wait. An install is a script's own when its environment has
  `npm_package_optional`: only npm's reify sets it and children inherit it. No-COI has the same rule in
  `no-coi-install-turns.ts`.
- **The project's scripts belong to npm's own process**, after the install, outside the queue. For
  `npm` a program started, that process is the program's child, with its stdio.
- A package's script has no terminal and its output shows only when it fails, as with npm.
- **A native build stays impossible.** `node-gyp`, `node-pre-gyp`, `prebuild-install` fail with npm's
  report and one more line that names the package and the reason.

## Consequences

Not npm's, each stated in `docs/public/compat/package-tooling.md`:

- `ensure`/`toolchain.install` have no script host: the refusal by name stays there.
- A package's script that installs in another directory with an environment it emptied is not known
  for one: its install waits for the outer one, until Ctrl+C.
- A package's script that installs into the project being installed gets
  `NotImplementedError('npm.install-in-script')`; npm lets the two race over one tree.
- Settings from `.npmrc` and flags do not reach scripts as `npm_config_*`, `registry`,
  `ignore-scripts` and `loglevel` excepted.
- After a failed install every command is as before. npm 11.21.3 leaves a command the new version
  brought as a link to nothing, and loses those of unchanged packages inside the replaced one.
- `npm_package_config_*` is given on every install; npm 11.21.3 loses it when it installs from a lock.
- `allow-scripts` in `.npmrc` and `npm rebuild` are not there.

## Alternatives

- The original npm for these projects: ADR-0650, reopen only with new numbers.
- Scripts after the install left the queue: a later command would see a tree whose scripts have not
  run, and a failure would have nothing to put back.
- A pass for every install while scripts run: another terminal's `npm install` would change the tree
  under them.
