# ADR 0614: Deliver verified load-time twins through the Workbench owner

Status: Accepted
Date: 2026-12

## Context

Original npm leaves the native entries on disk. Synchronous Worker XHR
follows redirects, sends same-origin cookies and buffers the whole body
before notifying the caller. The registry route requires anonymous reads,
redirect refusal and byte limits.

## Decision

COI Node Workers filter resolved paths and package names in memory. On
first match the Worker reads the catalogue over sync RPC. The async owner
loads npm-client's delivery module at that point. Only an exact catalogue
hit requests a root. Nested Workers relay both calls.
The owner validates the rule and registry scope, verifies SHA-512 against
the exact twin's metadata, extracts into private storage and records file
digests last. Gate the mount on this version's subtree in the full
persistence ledger. Each version owns one flat `.twin+` directory beside
`tree`, keyed by registry, name and version. Project open gates on container
durability. Save and reset carry the directories with the project. Before
download, persist the empty version directory. Delete plus recreate on
retry clears failed subtrees. Non-recursive mkdir keeps every mutation
inside the version, including quota recovery. On reopen verify every file against the record.

Mechanism sweep (fault classes, Class-kill) — npm-client installer-walk
shares pending tarballs and installer-sources shares metadata for one install.
Neither owns publication across running programs. Private guest writes
bypass project publication (ADR-0531). Each open project shares one promise
per twin through publication and evicts failures. Close unregisters delivery,
aborts downloads and joins those promises before project storage can change.

## Consequences

- No package discovery scan. The first matching resolution can block on I/O.
- Each Worker sees only its requested packages under `/.rifty/twins`.
  Guest locks and trees never receive those bytes. Cache trust starts with
  the configured registry. Offline reuse requires a verified cache hit.
- Existing install-time Rollup shims keep their installed companion.
  Direct readers and bundler-internal resolution still see original files.

## No-COI SDK

The owner also runs guest code, so synchronous resolution cannot wait on
that owner. Before each in-place Node invocation, including each side of a shell
chain, inspect npm's hidden locks above the resolved main and cwd up to VFS root.
Read changed locks only. Alias names come from the lock record. No directory
scan. A project may pay for an installed binding the program never loads.
Delivery failures surface only on use. Resolution still checks the actual
package, version and subpath. Only this launch's discoveries can redirect.

The nearest physical lock holds one attempt per version across aliases. An in-place launch
reuses it until a load consumes its error or the lock or registry changes.
The first unrelated launch can still wait for a cold binding.

Children ask over the SW bridge only on a matching load, for that version.
A fresh ask replaces the attempt, including on failure. At 20 s the owner
returns a continuation inside the bridge's 30 s limit. Kernel stdin binds
to the physical caller. Here descendants share that caller, so each pending
reply also needs its own ID. Resuming consumes the ID and rejoins the
original promise even after another load. Closing the route drops the IDs.
Command stop and parent exit abort and join outstanding delivery.
Only delivery gates on private cache failures in the full ledger.
The SDK captures fetch, timers and promise operations before installing guest globals.
Both hosts allow 30 s without progress and npm's 5 min per HTTP request.
The installer semaphore bounds parallel downloads across distinct versions.
Each cached version gets a top-level directory with the reserved `/.rifty-twins+` prefix.
Guest writes pass through the permanent project policy, including links.
Recovery images include the cache. Reopening rechecks the digests.

## Original npm’s esbuild lifecycle

npm runs the package’s postinstall before publishing its hidden lock. The
upstream script has no `rifty wasm32 LE` platform. Keep that identity and
npm’s dependency selection. Both hosts adapt only a CommonJS installer main.
Imports and an explicit `ESBUILD_BINARY_PATH` bypass the adaptation.

Through 0.28.2, check SHA-256 of the installer, launcher and API at their
entry points. Normalize the embedded version in the latter two. A new
in-range patch can change all three before fingerprints exist. Assume
upstream bytes there to keep Vite's range installable. This misses edits
except the override upstream persists at the start of `lib/main.js`.

The program starts `node <package>/bin/esbuild --version` in a child, the
same launcher npm links. Resolution delivers
`esbuild-wasm` of the exact package version. Require exit zero and exact
trimmed output. The SDK can read the manifest above this launcher as a
discovery hint before the hidden lock exists. Delivery shares concurrent
requests. A manifest hint keeps no failed attempt across launches. A
matching hidden lock takes precedence once published.
A missing version, integrity failure or wrong CLI output fails installation.
No hardlink, platform binary, wrapper edit or lock entry for the twin.
Remove the adaptation when the upstream installer supports this platform.

## TypeScript 7

Microsoft publishes `@typescript/typescript-wasip1-wasm` with every release since 7.1.1-rc, from
`typescript`'s commit, outside its `optionalDependencies`. Range `^7.1.2`: no build exists for 7.0,
prereleases stay out.

- Redirect `lib/tsc.js`, not `getExePath.js`: the first is the launcher itself, the same bytes in
  7.1.1-rc, 7.1.2 and 7.2.0-dev; the second changed between rc and release.
- The twin ships a program and no command. Its entry's source is rifty's (the lightningcss twin's
  way): run `lib/tsc.wasm` under `node:wasi` in this process. `lib/tsc.js` does the same to its
  platform binary, by `process.execve`.
- Rejected: an install-time recipe (a second mechanism for the original npm, and a lock that is not
  npm's); admitting the wasm package as the platform's (`typescript` never names it, so npm would
  not install it).
- `FORCE_COLOR` when stdout is a terminal and nothing says otherwise: Go's wasip1 cannot ask.
- 14 MB packed, 58 MB unpacked: this rule's size limit is 128 MB, others keep 32. Without COI only a
  launch of `tsc` prepares it, not every program beside an installed typescript.

Remove when `typescript` picks the wasm build itself on a platform without a binary.

## pnpm 12

From 12 on `pnpm` is a native binary with no build for this platform. Its publisher releases the same
version for WebContainers, `@pnpm/wasm`, from 12.9.1 on. Range `>=12.9.1 <13`.

- One redirect serves every way in: `bin/pnpm.mjs` → `dist/pnpm.mjs`. The package's own shell
  placeholders (`pnpm`, `pnpx`), `npx pnpm`, `npm install -g pnpm` and corepack all start that file.
- `install.js` ends with "does not ship a prebuilt binary". As the main it is replaced: it puts a
  program that imports `bin/pnpm.mjs` where the native install puts the binary.
- The twin has the version the project pins (`packageManager`), not the installed one: pnpm switches
  to it by a download of its own, which the wasm build refuses. Read where pnpm reads it: the
  workspace root, the directory of `--dir` (after a script's name it is the script's), the nearest
  `package.json` above. `pmOnFail`, `manage-package-manager-versions` and their environment names
  keep the installed version.
- A pin below 12, 12.0.0–12.9.0, a prerelease and pnpm 13 are refused by name, with what works.
- Rejected: `process.versions.webcontainer` (the package then only says to install `@pnpm/wasm`, and
  rifty is none); a rewritten spec at install (npm's lock and `npm ls` would name another package).
- Its threads load their files from the twin: an entry anywhere in a twin mounts it, not only a
  redirect's target.
- It needs shared memory: refused by name without cross-origin isolation.
- Its rare `memory access out of bounds` is told with pnpm's version and what to do, status 1, no
  retry (12.30.1, an install inside `pnpm run`; met on Node 24.16.0 too, 1 of 23 runs).
- 21 MB packed, 66 MB unpacked: size limit 128 MB.

Remove when `pnpm` picks the wasm build itself on a platform without a binary.

## Corrections

- 2026-12-29: a write still going on past its report time is not a refusal. `flush()` lists it among the failures after 30 s
  (ADR-0358). On a busy persistent project (`pnpm install` of Excalidraw) delivery took that for one, deleted the verified
  package, and `esbuild`'s postinstall ended the install with 1. The gate of «Gate the mount on this version's subtree in the
  full persistence ledger» stands. It now waits for the write's real end (`fence()`), five minutes at most: what one request
  of the download may take. Closing the project ends the wait.
  - A refusal is as before, with the disk's reason in the error. What shared the batch of the refused cache, the project's own
    files, is written again (`retryReplica`): that batch left it unsaved until its next write. First the emptied cache lands,
    then they go. What the disk had refused before the cache's files were written is left alone: taken along, a file too big
    for the disk would have the others refused with it.
  - Rejected: to give the package before the disk has answered. A refusal that comes later finds the cache in use. Left there it
    closed the project at the user's next edit and kept small files unsaved; deleted, it was gone under the program and under
    whoever had kept its path.
