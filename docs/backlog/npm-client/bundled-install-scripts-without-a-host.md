---
area: npm-client
status: draft
title: An install where nobody runs scripts passes in silence over the install script of a package bundled in another's tarball
created: 2027-01-01
why: the install resolves, the lock is written and the script has not run; the same script in a package with a tarball of its own is refused by name
user_story: As a developer whose project needs a package that bundles one with an install script, I want the opened project to tell me that the script did not run, but today it opens as if all were in place
sources: [docs/backlog/npm-client/reference/bundled-install-scripts-without-a-host/probe.mts, docs/backlog/npm-client/reference/bundled-install-scripts-without-a-host/locks.mts, docs/public/compat/package-tooling.md, PR #2292]
code: [packages/npm-client/src/install-packages.ts, packages/npm-client/src/install-tree.ts, packages/npm-client/src/project-tree.ts]
---

## Context

Audit D05, S4. Nobody runs scripts in `install()` without `scripts`: the Workbench's own install when a project opens
(`ensure`), the no-COI `toolchain.install`, an embedder's call. `refusal()` (`install-packages.ts`) is asked about
`placedPackages(root)` alone, which leaves out what is bundled.

Runs below: `main` 45f45b5e25, 2027-01-01, Node v24.16.0, Linux x64, npm 11.21.3, a local registry. `probe` =
`docs/backlog/npm-client/reference/bundled-install-scripts-without-a-host/probe.mts`; set `TMPDIR` first.

`pnpm exec tsx <probe> defect`, the package with `install` in its scripts:

| | npm | `install()` without `scripts` | `/project` after |
|---|---|---|---|
| bundled in a required package | exit 0, the script ran | resolves; again: resolves | `node_modules`, `package-lock.json`, `package.json` |
| with a tarball of its own | exit 0, the script ran | rejects: `npm-client.lifecycle.install` | `package.json` |

`pnpm exec tsx <probe> paths`: the same two through the package authority (`activate-and-ensure`) and
`installToolchainPackages`, in Node, not in a browser. The bundled one: the project opens without a failure told, the
no-COI install resolves. The other: both give the refusal's text.

How often: not measured on npm. In this repository `pnpm exec tsx <…>/locks.mts` finds none: 190 `package-lock.json`
with 50 `inBundle` entries, 0 of them with `hasInstallScript`; 426 `.tgz`, 4 with packages in `node_modules` (146), 0 of
these with `preinstall`, `install`, `postinstall` or a `binding.gyp`.

## Tried

Kept on the branch `t3/d05-kept-aside`, not merged (PR #2292). Reviewed: 18ad85e1e2. `refusal()` looks at what is
bundled in the package too: a required owner is refused with both names, an optional one is left out.

`pnpm exec tsx <probe> forms`; for the attempt, `git checkout 18ad85e1e2 -- packages/npm-client/src` first. "Silent" =
npm runs the script, rifty installs the package and says nothing. One word = the same without a lock, by npm's lock and
by `npm ci`; "by the lock" without `npm ci` beside it = both. The registry has the bundled package too, at the same version,
unless a row says it does not; the rows "no script in the registry" show where its script there changes an answer. "Scripts run" = `npm install` in rifty's terminal, the same in both.

| The package with the script | npm | rifty, scripts run | nobody runs them: `main` | the attempt |
|---|---|---|---|---|
| a package of its own, `postinstall` | runs | runs | refused | refused |
| a package of its own, `"install": ""` | does not run | does not run | refused; by the lock installed | installed |
| a package of its own, `"preinstall": ""` and a `postinstall` | runs | runs | refused | refused |
| bundled, `postinstall` | runs | runs | **silent** | refused |
| bundled, `preinstall` | runs | runs | **silent** | refused |
| bundled, `install` | runs | runs | **silent** | refused |
| bundled, `prepare` alone | does not run | does not run | installed | installed |
| bundled, `"install": ""` | does not run | does not run | installed | installed |
| bundled, `"preinstall": ""` and a `postinstall` | runs | runs | **silent** | refused |
| bundled, the owner has both spellings of the field | runs | runs | **silent** | refused |
| bundled in a bundled one | runs | runs | **silent** | refused |
| bundled, beside the bundled one that needs it | runs | runs | **silent** | refused |
| bundled, the owner by an alias | runs | runs | **silent** | refused |
| bundled, the owner is needed by a dependency | runs | runs | **silent** | refused |
| bundled in each of two owners | runs | runs | **silent** | refused |
| bundled, the owner in `devDependencies` | runs | runs | **silent** | refused |
| bundled, nobody asks for it | runs | runs | **silent** | refused |
| inside a bundled one, nobody asks for it | runs | runs | **silent** | refused |
| inside a bundled one, nobody asks for it, not in the registry | runs | runs | **silent** | refused |
| bundled, the owner is optional | runs | runs | **silent** | left out |
| bundled, optional to its owner | runs | runs | **silent** | refused |
| bundled, optional to its owner, the script fails | runs | runs | **silent** | refused |
| optional, with a tarball of its own | runs | runs | left out | left out |
| the same, its asker bundles another | runs | runs | left out | left out |
| in the tarball, not named in `bundleDependencies`, not in the registry | does not run | runs | installed | installed |
| the same, the registry has it | runs | runs | **silent** | **silent** |
| not in the tarball, for another `os`, a bundled one asks; 1st lock | does not run | does not run | installed; `npm ci` lock not in sync | installed; `npm ci` lock not in sync |
| the same, 2nd lock | does not run | does not run | installed | installed |
| the same, 2nd lock, `omit-lockfile-registry-resolved=true` | does not run | does not run | installed | installed; by the lock refused |
| the project bundles the owner | runs | runs | **silent**; by the lock refused | refused |
| the project bundles what needs the owner | runs | runs | **silent**; by the lock refused | refused |
| the project bundles the owner, no script in the registry | runs | runs | **silent**; `npm ci` refused | refused |
| the project bundles what needs the owner, no script in the registry | runs | runs | **silent**; `npm ci` refused | refused |
| the project bundles a package of its own tarball | runs | runs | refused | refused |
| the project bundles the owner, `"install": ""` | does not run | does not run | installed; by the lock refused; `npm ci` installed | installed; by the lock refused; `npm ci` installed |
| the project bundles the owner, `"install": ""`, no script in the registry | does not run | does not run | installed | installed |
| the project bundles the owner, not named in it, not in the registry | does not run | runs | installed | installed |
| the project bundles the owner, not named in it, the registry has it | runs | runs | **silent** | **silent** |
| the project bundles the owner, nobody asks for it | runs | runs | **silent** | refused |
| the project bundles the owner, nobody asks for it, not in the registry | does not run | runs | installed | refused |
| the project bundles the owner, inside a bundled one, nobody asks, the registry has it | runs | runs | **silent** | refused |
| the project bundles the owner, inside a bundled one, nobody asks, not in the registry | does not run | runs | installed | refused |
| the project bundles the owner, which is optional | runs | runs | **silent**; by the lock left out | left out |
| the project bundles the owner, which is optional, no script in the registry | runs | runs | **silent**; `npm ci` left out | left out |

The attempt also names the script that runs for a package of its own with `"preinstall": ""` and a `postinstall`, no lock;
`main` names `preinstall`.

Put aside because its answer to "is this package bundled in that one" parted from npm again after each repair:

| Head | How it asks | Parted from npm at |
|---|---|---|
| 6cd2658442 | `inDepBundle` | silent: the project bundles the owner. Refused, `main` installs: "for another `os`", both locks; and a bundled `"install": ""`, which is about the script, not the tarball |
| f034da8ffd | `getBundler`, the owner taken as the top | refused, `main` installs: "for another `os`", both locks |
| 18ad85e1e2 | and no `resolved` | refused, `main` installs: the same by a lock with `omit-lockfile-registry-resolved=true` |

Each row: `git checkout <head> -- packages/npm-client/src`, then `forms "project bundles"`, `forms lock` and
`forms bundled,`.

Two more at 18ad85e1e2, seen only when this was written. Silent, on all three heads: a package that is in the tarball, not
named in `bundleDependencies`, and in the registry too. Refused where npm does not run the script and `main` installs,
since f034da8ffd: the project bundles the owner, nobody asks for the package, the registry does not have it.

The top commit of the branch (6e9d4d8e88, and no `integrity`) installs by the lock without `resolved`, all else in the
table as 18ad85e1e2; not reviewed.

Why: Arborist's tree has no answer to "came in that tarball". `getBundler`, and `inBundle` and `inDepBundle` made of it,
go by `bundleDependencies` and by who asks for the package. So they say yes to a package with a tarball of its own that a
bundled one asks for, and npm writes `inBundle: true` beside its `resolved` in the lock. npm's `reify.js` keeps a set of
those it expected in the tarball and did not find (`#bundleMissing`). Only the unpacked tarball tells. To decide there,
when the bundled packages are read (`addBundled`, `install-tree.ts`): not checked.

Decided in the attempt, not on `main`: a required owner is refused whole also when the bundled package is optional to it.
npm runs that script and, if it fails, removes the bundled package alone: exit 0, the owner stays (`defect`, `o-fails`).

## Beside it, on `main`

- "Left out" in the two rows "optional, with a tarball of its own": since 2027-01-01 with a warning in `onWarning`
  (`optional <name> is left out: … npm-client.lifecycle.<script> …; npm install in the terminal runs the script
  and keeps the package if it succeeds`), `tests/integration/npm-optional-script-without-host.parity.test.ts`. What is bundled still says nothing.
- A package with a tarball of its own and `"install": ""` is refused where nobody runs scripts and there is no lock. npm
  runs nothing for it, and by npm's lock rifty installs it: `forms "of its own"`.
- With scripts run, rifty runs the script and npm does not in the four forms of the table with "does not run | runs". In
  all four the registry does not have the package. Where it has it, npm runs the script too. Not every package the registry
  lacks is one: "inside a bundled one, nobody asks for it, not in the registry" runs in both. `forms registry`.
- The project bundles the owner, whose `dependencies` have the package, and the bundled copy has `"install": ""`: by npm's
  lock the install is refused when the registry's package has a `postinstall`, in the attempt too, and passes when it has
  none. npm runs nothing in either. `forms "project bundles"`.

Dedup: `postinstall-scripts.md` has the refusal of `ensure` and `toolchain.install`, not what is bundled;
`bundled-package-commands.md` is about commands. Nothing on this in `docs/process/traps.md` or `docs/adr/README.md`
§Declined concepts (searched: bundled, lifecycle, install script).

## Next

Owner npm-client. Trigger: a project that needs such a package, or work on what rifty reads from unpacked tarballs.
