---
area: npm-client
status: draft
title: An optional `file:` directory with an install script refuses the whole install where nobody runs scripts
created: 2027-01-01
why: npm installs the rest whether the script succeeds or fails; rifty installs nothing, so a Workbench project with such a directory opens without its packages until someone types `npm install`
user_story: As a developer whose project has an optional directory with an install script, I want the opened project to have its other packages, but today it opens with none
sources: [docs/backlog/npm-client/reference/optional-directory-script-without-host/probe.mts, docs/backlog/npm-client/reference/optional-directory-script-without-host/table.mts, docs/backlog/npm-client/reference/optional-directory-script-without-host/main.txt, docs/backlog/npm-client/reference/optional-directory-script-without-host/attempt.txt, docs/public/compat/package-tooling.md, PR #2327]
code: [packages/npm-client/src/installer.ts, packages/npm-client/src/install-scripts.ts, packages/npm-client/src/installed-tree-cleanup.ts]
---

## Context

Audit D84, S4: loud, a rare form. Nobody runs scripts in `install()` without `scripts`: the Workbench's own install when a
project opens (`ensure`), the no-COI `toolchain.install`, an embedder's call. `installer.ts` refuses the first linked
directory that has a script and does not ask whether it is optional. An optional package of the registry is left out.

Runs: `main` d6488c5f3f, Node v24.16.0, Linux x64, npm 11.21.3, a local registry; output in `main.txt`. `<ref>` =
`docs/backlog/npm-client/reference/optional-directory-script-without-host`; set `TMPDIR` first.

`pnpm exec tsx <ref>/probe.mts forms`; `d` is the directory, its `postinstall` succeeds or fails:

| `d` is | npm | rifty, nobody runs scripts |
|---|---|---|
| optional to the project | exit 0; `d` there, or gone if the script failed | rejects `npm-client.lifecycle.postinstall`; no package, no lock |
| optional to a registry package | the same | the same |
| optional to a workspace member | the same | the same |
| needed by an optional directory | the same | the same |
| optional, beside an optional registry package with a script | the same | a warning that the package is left out, then the same |
| required (control) | exit 0, or 3 if the script failed | rejects, the same |
| needed by an optional registry package alone, which has a script too | exit 0; `d` there, or gone if its script failed | resolves, the rest is there; the package is left out with a warning that does not name `d`, and `d` with it |

Rifty's terminal does as npm in every row. `table.mts` makes more forms, with five commands in a row, none of them the
last row's: no install went through where `d` has a script (`table.mts summary`).

`<ref>/probe.spec.ts`, in Chromium: a Workbench opens such a Vite project `degraded`, with that refusal as the reason, and
`vite` is not there.

## Tried

PR #2327, closed: `d` left out with a warning, the rest installed. Kept on the branch `t3/d84-attempt-kept-aside`, its
probes in a patch there. Three review rounds, each with more forms that `main` refuses and leaves whole:

| Round, head | Went wrong |
|---|---|
| 1, 25b74e56c3 | the command of what went stayed in `.bin`, a link to nothing; a required package that shares the command was left without it; the warning named `d` where the project asks for the package that needs it |
| 2, 16a883fedc | "there already" was asked of the link's text and of directories with a script alone: `d` behind an absolute link, a link of the user's in its place, and what goes with `d` were taken away |
| 3, 39d0f3ba95 | `d` that is there was taken away when the new tree has it in another place or under another name |

The third, `probe.mts moved` (`main.txt`, `attempt.txt`): `d` is there for `carrier`, then the project asks the registry for
`d@2.0.0`. npm puts the directory in `carrier/node_modules/d`; `main` refuses and it stays; the attempt ends well,
the link is gone, and the lookup of `carrier` finds `d@2.0.0`.

The attempt also opens another loss. An optional registry package with a script that is there and works is taken away by an
install without scripts, on `main` too. Where `main` refuses, that package stays; with the attempt it is gone:
540 of the 5940 steps of `table.mts compare` (`attempt.txt`), 108 at each of the five commands: once gone, it is counted at
each later one. `scripted-package-taken-away-without-a-host.md`.

Why it did not converge: the promise is about what stands, and the fix asked about places in the new tree. What goes is
decided elsewhere, from the old tree and the disk (`removeReplacedPackages`; for `npm ci`, all of `node_modules`). Two
answers to one question part at each form nobody thought of.

## Ideas

- Ask the removal itself: before the first write, run it without its effect; if it would take anything away, refuse.
  Measured for registry packages, as prototype 2 of `scripted-package-taken-away-without-a-host.md`: it refuses where `main`
  installs. Not measured with the attempt.
- Not measured: leave a directory that is there and warn that its script did not run again. npm runs a directory's script at every
  install (`probe.mts again`), so what the script made may be old while the project looks whole, and at open the warning shows nowhere.

## Beside it

Dedup: `bundled-install-scripts-without-a-host.md` is about what is bundled, `optional-directory-chain-silent.md` about a
registry package behind directories, `linked-directory-gaps.md` about directories where scripts run. Nothing on this in
`docs/process/traps.md` or `docs/adr/README.md` §Declined concepts (searched: lifecycle, install script, optional).

## Next

Owner npm-client. Trigger: a real project with such a directory, or `scripted-package-taken-away-without-a-host.md`
closed.
