# ADR 0665: npm's own Arborist decides the tree and writes the lock

Status: Accepted
Date: 2026-12

> TL;DR: placement, peers, `optional` and `package-lock.json` come from npm 11.21.3's bundled
> `@npmcli/arborist` over rifty's VFS and registry client. Rifty adds only its substitutes, as lock
> entries Arborist reads again. Replaces the walk of ADR-0042, the partial re-resolve of ADR-0023 and
> the clauses named below.

## Context

rifty placed packages by its own walk: first come, first at the root, no peers, order of
`package.json` decides. Ordinary projects got trees npm does not make: NestJS 11 with a wrong
`content-type`, two Reacts after 18 → 19, `ajv-keywords@5` beside `ajv@6`; host `npm ci` refused the
lock. Closed PR #1073 repaired the walk and its review found the next graphs (cycles, a failed
package under an optional one, peers). npm's rules are its code, not a table to copy.

Measured before: the whole of npm as the installer costs 128 s against 6 s on Nest (ADR-0650).
Arborist's ideal tree alone is 0.35 s for 599 packages; the slow part is reify, which stays rifty's.

## Decision

- **Bundle.** `tools/publishing/generate-npm-arborist.mjs` takes Arborist from the npm tarball the
  original npm runs from, text unedited: `buildIdealTree`, `loadActual`, `loadVirtual`, `Shrinkwrap`,
  npa, pick-manifest, `calcDepFlags`. Reify, audit, git, glob, SPDX are left out and throw by name when reached.
  `pacote` is rifty's registry client, `fs` the VFS. Loaded by the first install, not at start.
- **Rifty's part of the tree.** Run 1 is npm's tree of the project. Twins (`esbuild-wasm`,
  `lightningcss-wasm`, `sass`, `@rollup/wasm-node`, `bcryptjs`) are then written into the lock text as
  edges, and Arborist runs again until each is in place: npm puts them beside the tree it has, whose
  packages none of them, nor what they depend on, replaces (`canReplaceWith`; between real packages npm
  would): the project's lock and requests know nothing of a twin. The same lock given twice is refused
  by name (`npm-client.twin-placement`), never run a third time. The added edges leave the final lock.
- **What only a replaced package needs** is in the lock and not on disk: none of its code runs. So
  Arborist asks for the metadata of all of it, as npm does, and rifty for no archive, no install
  script. The same for what a recipe leaves out of a twin (`@parcel/watcher` of `sass`), unless the
  project or a package asks for that twin itself; an optional peer (`sass` of Vite) is no request.
  Asked again when an optional package fails, and once the tarballs show what is bundled in them.
- **What is bundled in a tarball has the last word**, as in npm's reify: after the last run it
  replaces npm's guess with all below it, what it hides outside goes (`#pruneBundledMetadeps`), and
  nothing is resolved again. Giving it back to Arborist as a request does not end.
- **The lock is npm's text**: its key order, its layout (package.json's indent and newline), a
  substituted package with its real `resolved`/`integrity`. Over it only `rifty.shadowSubstitutions`
  and the recipe id on that entry. Bytes already there are not written again (ADR-0023);
  another layout or a byte order mark is replaced by npm's text, as npm does.
- **`install()` never decides by that trace**; a damaged or older one is written anew. Readers with no
  resolver (snapshots, Eddy bundles, reopened projects) still check it whole (`shadow-trace-drift`).
- **An incomplete lock is repaired**, as `npm install` does: missing or orphan entries, bundled
  packages that differ from their tarball. Missing `resolved`/`integrity` rifty fills in; npm leaves
  them out.
- **A version rifty wrote and cannot give is refused by name**; one npm wrote, which the only
  substitute cannot cover (no-COI), is picked again within its range.
- **Without a lock Arborist reads `node_modules`**, as in npm, but does not see there: a directory of
  no version (what an install cut off left; npm keeps its place and nests the package), a version its
  only substitute cannot cover, another project's tree that the Workbench replaces.
- **Optional** packages leave the disk with everything only they brought; the lock keeps them. A
  package needed by nobody but its own tarball stays, `extraneous`, as in npm.
- **An optional package whose tarball does not come** stays when `node_modules` holds this name and
  version at this place: npm would not have asked for it. A required one still fails the install
  before the first write (backlog `npm-client/installed-packages-are-fetched-again`).

- **`npm ci`** (`frozenLockfile`) compares the lock's own tree (`loadVirtual`) with the ideal one, as
  npm does, and refuses in npm's words before anything changes. The lock is not written, and may
  come from npm or from a rifty on another host or catalog. So what stands in for which package here
  is in npm's record of the disk, `node_modules/.package-lock.json`, field `rifty`: it goes with the
  tree it describes. Readers of a saved project take the record first, `package-lock.json` without
  one. A pin the only substitute cannot cover is refused here, not picked again. Arborist runs again
  for the substitutes, and may then move a pinned package: after each run every lock entry is put
  back at its place and version, and what took it goes beside whoever asks for it. The tree is the
  lock's entries, the substitutes with what they need, and what the tarballs bring.

Stricter than npm, on purpose: a tarball that writes outside its package fails the install across an
optional edge too. Refused by name: a package whose tarball bundles its own twin
(`npm-client.bundled-twin`), `npm-shrinkwrap.json`, `yarn.lock`, lock v1. Lock v2 stays v2, as in
npm; its `dependencies` for older npms come from Arborist with the tree, before anything is written, the
edges to twins hidden for that moment. A link is put on disk
as npm puts it (2026-12-29); what the target needs alone is written below the target. The project's
`node_modules` is the installer's, a directory behind a link is the user's: there a package that is
the same stays with every edit (but for `npm ci`), one of another version is replaced, one nobody needs
goes only while a lock and a link on disk say it is ours and no link of the user's is on the way. All
removal goes through `tree-remover.ts` (`check:npm-removals`), which refuses the rest by the path. From a lock npm looks for what is missing along the edges, and a
link has none, so it would not see a twin below one: `showLinked` (`ideal-tree.ts`) gives it one for
that look.

Replaced: ADR-0042 (placement), ADR-0023 (which subgraph is resolved again), ADR-0051's correction of
2026-12-23 (a required dependency of an optional package is now checked), ADR-0361/0543 where the
trace admits a replayed pin.

## Consequences

- The tree and the lock equal npm's byte for byte wherever nothing is substituted:
  `tests/integration/npm-placement.parity.test.ts`; with a twin, all but the twin:
  `tests/integration/npm-twins.parity.test.ts`; `npm ci` over random projects and damaged locks:
  `npm-ci-random.parity.test.ts`.
- +267 KB (88 KB gzip) in a chunk of its own.
- An npm upgrade regenerates the bundle; `check:npm-arborist-drift` holds it to the vendored tarball.
- Removed from npm-client's API: `buildLockfile`, `resolveOverride`, `ResolvedOverrideTarget`.

## Corrections

- 2027-01-01 — «Asked again when an optional package fails»: can come too late, it is asked after the download
  loop. When the download of that package and of a dependency nothing else here needs fail in one loop, and
  Arborist still has the dependency required (by a required package that is replaced), its failure can throw
  before the question is asked; the install then fails, as npm 11.21.3's does. Forms: backlog
  `npm-client/fetch-failure-beside-replaced-package`.
