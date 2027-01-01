# @riftydev/npm-client

In-browser npm installer.

Pieces:

- **`resolver`** — semver matching: `1.x`, `^1.2.3`, `~1.2`, `>=1.0.0 <2.0.0`, exact, dist-tags.
- **`registry`** — `RegistryClient` with a pluggable fetcher (real `fetch` for live use, mock fetcher for tests).
- **`unpacker`** — gzip + tar extraction into the VFS.
- **`linker`** — writes the `node_modules` tree npm's Arborist decided (`ideal-tree`, `install-tree`).
- **`overrides`** — applies the shadow registry (D-005) before resolution.

`install({ vfs, cwd, registry })` reads `<cwd>/package.json` and installs
`dependencies`, `devDependencies`, and optional root dependencies, applying
string-valued `overrides`. The older explicit form
`install(name, version, deps, opts)` still works for callers that already have a
dependency map. Each `bin` command becomes a relative symlink in the containing
`node_modules/.bin` directory. Its target gets mode 0o755. The per-file OPFS layout
keeps executable import launchers. Raw stores expose links via `readlink` (ADR-0596). Non-registry specs such as `file:`/local paths, `workspace:`,
git/GitHub shorthand, URL tarballs, and npm aliases throw named
`NotImplementedError`s instead of pretending to work.

Packages with install scripts (`preinstall`, `install`, `postinstall`) need
`InstallOptions.scripts`: an `InstallScriptHost` that runs one shell line with a
cwd and environment and renames a directory. `install()` calls it in npm's order
and undoes the install when a required package's script fails
(`InstallScriptError`). Its `denies(pkg)` refuses a package's scripts (npm's
`allowScripts`); `pkg.resolved` is the lock's archive URL npm names a package by, empty where the lock had none. Without a host, and without `ignoreScripts`, such a
package throws a named `NotImplementedError` (ADR-0649).

`InstallOptions.registry` is optional. All install forms retain local lockfile,
packument-cache and integrity-checked tarball replay. A required network miss
throws `NotImplementedError`; configured Eddy without a registry rejects before
prefetch or callbacks. Optional-dependency warning/skip behavior remains. This
capability is independent of npm CLI `--offline` semantics (ADR-0398).

For a named update, pass `updateNames: ['ms']`: those root requests consult
registry metadata even when their locked version still satisfies the range.
Other roots and covered descendants retain pins. Omit it for ordinary manifest
install/replay. Updating an existing lock uses incremental resolution; fresh
installs still support Eddy (ADR-0504).

`skippedOptionalDependencies`, when present on the result, reports root optional
requests that were skipped: selected name/version, or null if resolution failed.
It describes resolution, never successful installation. Shell saves use these
facts; npm11.17 can produce a null-name alias for unresolved optionals. Reusing
npm aliases remains the explicit unsupported-spec ceiling above.

## Why none of this hits the live registry in tests

We pin a mock fetcher in the test harness. Real-network installs are exercised manually; CI uses fixtures. This matches D-004's contract.
