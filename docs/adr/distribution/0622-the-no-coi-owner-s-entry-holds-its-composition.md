# ADR 0622: The no-COI owner's entry holds its composition

Status: Accepted
Date: 2026-12

> TL;DR: the no-COI owner core names no builtin group and no lazily loaded part; its entry hands
> `startNoCoiOwner()` one composition of loaders. The stock entry lists everything; an op whose
> part is absent throws `NotImplementedError` naming the capability.

## Context

Epic `no-coi-composable-sandbox`, map item 5. ADR-0616 put the builtin lists at the entry, but
`no-coi-toolchain-owner.ts` and `no-coi-owner-program.ts` still imported every group and every op's
chunk: no entry could leave one out, so no set could be smaller than the stock owner.

## Decision

1. `startNoCoiOwner(composition)` (`workers/no-coi-toolchain-owner.ts`). `NoCoiOwnerComposition`
   (`no-coi-owner-composition.ts`) holds:
   - `program`: one `import()` of a module that lists the builtin groups and the shell installer
     and installs `no-coi-owner-program.ts` with them (stock: `no-coi-stock-program.ts`);
   - `childEntry`, `savedToolchain`, `snapshotApplication`: base;
   - optional `install` (`installer`, `claims`, `request`: capability `npm-install`) and
     `projectCommand` (`shell`).
   Each loader is the entry's own `import()`; the core calls it where it called its `import()`
   before, so ADR-0620's order stands: what is asked beside the runner, what is awaited after it,
   the deadline, `opened()`, the runner's failure first, the busy claim.
2. One string table, op → feature, what, capability: `install` → `sandbox.toolchain.install`,
   `command` → `sandbox.project.run`. Absent part → `NotImplementedError`, message ADR-0621 §3:
   `Not implemented: sandbox.project.run (the shell is not in this sandbox: add the 'shell' capability)`.
   Checked first in `dispatch`, before waiting for anything. The page sees a rejected promise;
   `project.run()` a `failed` outcome. `npm install` in a composed shell without the installer: the
   shell command's stderr and exit 1.
3. No catalog, ids, derivation, protocol field or public export. A typed capability value
   (`{ id, groups, absent, ops }`) is item 7's, when an embedder types names or the owner's and
   child's lists are shown to drift (item 6).

## Consequences

- Stock requests: the same files at every stage, both routes, memory and OPFS (bench `--runs 0`,
  base 7aed0eea0). Bytes, min/gzip: start set +0.77/+0.30 KB of 551.3/174.9 — the entry +0.60/+0.25
  (the composition: 9 loader paths, also in every child's load), the owner +0.17/+0.05 (refusal
  table); the program chunk +0.08. Esbuild's order of the owner chunk's static imports follows chunk
  names, so siblings fetched in one batch arrive permuted; timing series in the PR.
- The frontend-build set fixture is its own composition (`tests/no-coi/fixtures/no-coi-frontend-build-*`);
  each later cut deletes its line there.
- Not composed yet: the resident bin and net registry (`startBin` stays in the program, map item 5
  row 4: its own chunk would change start-bin's requests), OPFS storage (row 6: needs a vfs boot
  seam), twin preparation and the npm image (base, and only through `projectCommand`).
- The core keeps module state; `startNoCoiOwner` runs once per Worker.
