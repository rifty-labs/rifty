---
area: toolchain-build
status: draft
title: "What the install-claim guard changes in `fs` answers is proven against Node only in the browser"
created: 2027-01-01
why: parity-runner runs rifty's `fs` over a bare store, without the Workbench's install-claim guard; a Node divergence the guard makes passes there green
sources:
  - tools/node-parity-runner/README.md
  - docs/adr/playground/0261-root-bound-serialized-install-trust-claims-and-non-transferable-claim-ingress.md
  - tests/browser-unit/workbench-copy-node-modules.spec.ts
code:
  - packages/workbench/src/workers/install-claim-guard.ts
  - packages/workbench/src/workers/install-claim-fs.ts
  - packages/workbench/src/workers/owner-vfs-authority.ts
  - packages/workbench/src/glue/package-mutation-executor.ts
---

## Context

The guard sits under the guest's `fs` (COI: the package guard's intent preflight, then `OwnerVfsAuthority`;
no-COI: `InstallClaimFs`). Paths: every `…/node_modules/.rifty-install-stamp.json` and anything below it
(`isInstallStampPath`, canonical; in both hosts links are followed first, to where the bytes live). parity-runner's rifty side is
in-process `fs` without it: a case copying `node_modules` with a regular file at the record's place was
green (2027-01-01, `pnpm test:parity`) while the Workbench answered EPERM (E08). Only a browser row with a
Node run over the same tree sees it.

What the guard intercepts and whether a browser row compares it with Node today:

| `fs` call (via guard) | at / over the record | guard answer | browser row vs Node |
|---|---|---|---|
| `writeFile`, `appendFile`, `open` that truncates, `truncate` | at | EPERM | none |
| `open` `r+` | at | opens; EPERM at the first write by it | none |
| `mkdir`, `symlink`, `utimes`/`lutimes` | at | EPERM | none |
| `chmod`/`fchmod` | at | passes | none (`no-coi-chmod-restart.spec.ts` literal) |
| `unlink`/`rm` of the record or a tree holding it | at / over | passes, revokes | `npm-tree-removal.spec.ts`, `npm-two-installers.spec.ts` |
| removal inside a contents scope (`git rm`), page HostCommit removal | at | EPERM | none |
| `copyFile` to | at | EPERM | none |
| `copyFile` from, `fs.cp*` / `cp -r` of `node_modules` elsewhere | from | passes (ADR-0261 correction 2027-01-01) | `workbench-copy-node-modules.spec.ts` |
| `fs.cp*` / `cp -r` to any place named `node_modules`, a project's copy too | over | the record left out, all else copied (`cp -r node_modules/. T`, T a link of that name to a directory of another name, copies it too; ADR-0261 correction 2027-01-02); onto an installed `node_modules` COI may drop the record there (`backlog/npm-client/install-record-visible-in-node-modules`) | same spec, `{workbench-,}project-copy.spec.ts`, declared; the link and the dropped record: none |
| owner `cpSync` of a tree (`copyPlan`) | from | record skipped; no production caller copies a tree by it (Save and project copies: `copyManagedTree`, the claim by its capability) | none |
| `rename` from, to | at | EPERM | none |
| `rename` of a tree holding a record away | over | passes, revokes | none |
| `rename` onto a `node_modules` holding one | over | EPERM/ENOTEMPTY, COI drops the record | none (`backlog/npm-client/refused-rename-onto-tree-drops-record`) |
