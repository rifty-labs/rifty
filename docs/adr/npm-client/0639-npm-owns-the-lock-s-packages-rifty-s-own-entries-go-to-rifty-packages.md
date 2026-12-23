# ADR 0639: npm owns the lock's packages; rifty's own entries go to rifty.packages

Status: Accepted
Date: 2026-12

> TL;DR: an install over a lock keeps `packages` as npm would write it; what a recipe installs
> beside or instead of npm's package goes to `rifty.packages`, laid over `packages` on read.

## Context

rifty wrote its substitutes into npm's `packages`: `esbuild-wasm`, `@rollup/wasm-node`, a marked
`esbuild` without `resolved`/`integrity`. Every install over npm's lock then had to decide whose an
entry was. Three review rounds of PR #1016 each found an npm record lost to that decision
(`@esbuild/*`, `fsevents`, `bcrypt`), and real `npm ci` refused the lock.

Oracle: npm 11.21.3 leaves a lock untouched on `npm install` when package.json matches it
(`tests/integration/npm-real-projects.parity.test.ts`, 7 locks).

## Decision

- **Lock matches package.json → `packages` stays as written, every entry.** Only `rifty` changes.
- **package.json moved on** → an entry changes only where the install resolved the package anew or
  removed its last parent along the lock's own edges.
- **A replay trusts the lock's peers**: npm leaves a peer out of its range where it must (a Next.js
  project with eslint 10); that neither changes `packages` nor fails `npm ci`. Another edge out of
  its range is refused or resolved anew, as npm does.
- **A recipe resolved anew** has npm's entry in `packages`, written from that package's own
  packument (one request more), and its facade in `rifty.packages`: without the entry real `npm ci`
  took the lock and installed esbuild with no platform package. No packument, no install: refused
  before the first write.
- **`rifty.packages`** holds lock entries: the recipe's facade over npm's record, and every
  installed package that npm's edges do not reach (twin, its bundled copies, companion). Readers see
  `packages` with `rifty.packages` over it, `rifty.shadowSubstitutions` unchanged (ADR-0361).
- **`npm ci`** never changes `packages`, and a lock without a package rifty substitutes not at all.
  A recipe the lock does not name goes to `rifty`: a saved tree reopened after a page load has its
  adapters from the lock on disk. npm's own `ci` writes nothing.
- **The lock outranks Eddy.** A lock that covers the request preempts a fresh bundle also where only
  rifty's own substitute or companion is missing. Eddy resolves from the dependency set and has no
  request by lock, so it cannot serve that lock's versions. Extends the trigger-pin rule of ADR-0361;
  replaces "Eddy is asked for a missing companion" of ADR-0399. Any other uncovered edge still goes to
  Eddy: `backlog/npm-client/eddy-drops-existing-lock-pins.md`.
- **A substitute sits where the lock has its package**: with two esbuild versions each stays under
  the parent npm gave it.
- **Fresh lock (no lock on disk): as before.** Eddy hashes and serves that form; there is no npm
  record to protect.

## Older and newer locks

| Lock | Reader | Result |
|---|---|---|
| recipe entries inside `packages`, current catalog | this version | installs, bytes untouched; the first change moves them to `rifty.packages` |
| the same, written by 0.12.0 | this version | `EBROKENLOCK`, older catalog: refused before this ADR too |
| no recipe | either | plain npm lock |
| `rifty.packages` | rifty before this ADR | `EBROKENLOCK: shadow lockfile trace is malformed or unsupported`, nothing installed |

An older lock's marked trigger (`esbuild`) stays in `packages`: npm's record of it is already lost.
Snapshots keep the lock they carry; a tier change rewrites only `rifty` (ADR-0547).

## Consequences

- The question "whose entry" is asked once, by reachability, when writing.
- Real `npm ci` takes the lock after `npm install <name>` in a Vite project.
- `InstallResult.lockfile` is the merged view; the file on disk is not byte-equal to it.
- Peers rifty does not resolve stay a gap: `backlog/npm-client/npm-11-peer-placement-authority.md`.

## Alternatives

- Marks inside `packages` (before): see Context.
- Write no trace over npm's lock: a reopened project reads its runtime bindings from the lock.
- A second file beside the lock: two files to keep in step, lost on checkout.
