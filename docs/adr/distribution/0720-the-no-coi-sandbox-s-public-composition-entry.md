# ADR 0720: The no-COI sandbox's public composition entry

Status: Accepted
Date: 2026-12-28

> TL;DR: under `@riftydev/sdk/no-coi/*`, one subpath per capability part; a host composes by
> writing one module per realm stage whose static imports are that stage's parts, checked against one
> declared capability list; the frontend-build set ships ready, three host files as for stock.

## Context

Epic `no-coi-composable-sandbox`, map item 7. The owner (ADR-0622), child (`installNoCoiChildWorker`,
#1706) and service worker (three parts, #1657) compose, but only test fixtures over workspace
sources do it (`tests/no-coi/fixtures/no-coi-frontend-build-*`): a host on published packages can
take only stock. Measured on 3a3ec1b70c (design report for item 7; throwaway esbuild 0.28.0 builds
from sources, `minify`, `splitting`, es2022; prototypes and raw numbers kept with that report, not
in the repo). Bytes min unless gzip is named.

Constraints found:
1. A barrel leaks under `splitting` (every host needs it for the Worker's `import()`s): the set's
   child module importing one barrel of all capabilities emitted uncomposed fetch 32.5 KB, vm 30.3,
   net 145, shell 223, git 493 (ADR-0616 §2's finding again).
2. The same in packed `dist`: `createExecChildCommands` through shell's `./child-commands` emits
   357 KB for a host taking only it; its own tsup entry 7.3 KB.
3. No new `import()` or await: each stage is a host module whose static imports are its parts, and
   is the one `import()` the stage already has.
4. The owner awaits program and child modules together before install (`no-coi-owner-core.ts`): a
   check there costs no request and no await.

## Decision

Nothing below is on main at this ADR's date but the proof (Consequences): §1's ids, list and checks
are PR #1877's (ADR-0622, 2026-12-28 row), without the ready message's list; names, page, set and
reports are later PRs' (map item 7).

1. **Shape (A).** One subpath per part; nothing a composition can leave out shares a module with
   anything else; owner-stage parts never in a Node-stage part's module. The host writes the
   stages: worker entry (children load it too, so it imports no stage), owner, program, child. One
   declared list (`capabilities`) on the owner; every part carries its id. Checked before ready
   (requires: `net→fetch`, `fetch→web-streams`, `git→shell`, and `shell→git` until the shell
   composes without git; owner parts against the list) and at landing (program and child: each id
   that has a part in that realm composed or listed absent, else every program fails naming it).
   The ready message carries the list to the page. No bundler plugin, no runtime flag.
2. **Names** (user, 2026-12-28): the entry is `@riftydev/sdk/no-coi/*`; capability ids stay
   `child-process`, `worker-threads`, `readline`, `web-streams`, `vm`, `wasi`, `zlib`, `net`,
   `fetch`, `shell`, `git`, `npm-install`, `native-twins`, `opfs`; the set is `frontend-build`.
3. **The ready set** (user, 2026-12-28): one published worker entry, imported in one line as for
   stock, plus the building blocks; zlib in; storage memory (no `opfs` part). Its host:
   ```ts
   // worker.ts — the Worker URL
   import '@riftydev/sdk/no-coi/frontend-build-worker';
   // sw.ts — lifecycle + sync-fs bridge, no preview routing
   import '@riftydev/sdk/no-coi/frontend-build-sw';
   // page.ts
   import { createNoCoiSandbox } from '@riftydev/sdk/no-coi/page';
   const sandbox = await createNoCoiSandbox({
     serviceWorkerUrl: '/sw.js', toolchain: { workerUrl: '/worker.js' }, storage: { persistence: 'ephemeral' },
   });
   ```
   Stock's: the same three files (`@riftydev/workbench/no-coi-toolchain-worker`,
   `@riftydev/service-worker/sw`, `createSandbox` with `requireCrossOriginIsolation: false`).
   The set: base, `child-process`, `worker-threads`, `zlib`; every other id absent.
4. **Building blocks** (names proposed; their PR may rename before publish): `no-coi/worker`
   (`startNoCoiWorker`), `no-coi/owner` (`startNoCoiOwner`), `no-coi/program` (`noCoiProgram`),
   `no-coi/child` (`noCoiChild`), `no-coi/absent` (every absence: io's, shell's exec without sh,
   native twins' child hook), one per Node-stage capability (`no-coi/child-process`, …,
   `no-coi/git`; the last only once the shell composes without git: until then git is an id, its
   code in `no-coi/shell`), native twins' child hook `no-coi/native-twins-child`, owner parts
   `no-coi/opfs`, `no-coi/npm-install`, `no-coi/project-command`, `no-coi/native-twins`,
   `no-coi/native-twins-absent`, page part `no-coi/preview`, SW `no-coi/sw` (lifecycle) with parts
   `no-coi/sw-sync-fs`, `no-coi/sw-preview`. sdk files only re-export; each part is its own tsup entry in workbench / shell / runtime-js / service-worker.
   The entries a host imports bare (`frontend-build-worker`, `frontend-build-sw`) are listed in
   `sideEffects`, in the sdk (`false` today) and in the package behind them: else Vite and esbuild
   drop the import and emit an empty worker or service worker.
5. **Page** (user, 2026-12-28): `createNoCoiSandbox` takes the page's part (`preview`, net's); root
   `createSandbox` does not change.
6. **Reports** (user, 2026-12-28): the existing Node-feature rows turn `throwing` where their
   capability is absent (`node:vm`, `toolchain.dev-hmr`, `npm.install`, without child processes
   `child_process.spawn` and `.stdio`), plus one `throwing` row per absent capability with none (fetch, readline, native-twins, web-streams, zlib, wasi, git,
   opfs, and the shell's `sh`/`exec`: `child_process.spawn` stays `working`, a file runs), the
   capability named in its error; `checkSandboxSupport` takes the list. Stock lists everything:
   its report is unchanged.

## Rejected (same tree, same method)

- **B** — the owner hands the child module's list to a package-owned program core, no host program
  file: stock runner +1 file, child +1 file, child +3.26 KB; a child-module fetch failure becomes
  every program's.
- **C** — one value per capability for both Node stages, one list module: net's program-only part
  rides into every child, stock child +3.66–3.86 KB / +1.2–1.3 gzip, and with the list in the child
  module the program chunk depends on the child chunk. Its gain (write the list once) A allows a
  host for any set without net.
- A barrel subpath: constraint 1. A bundler plugin or virtual module: one per host bundler,
  machinery the contract is deliverable without. Runtime flags: goal §Decisions.

## Consequences

- Stock rewritten over A (a separate re-export layer, as stock would import public parts): same
  files at every stage, start −30 B, runner ±0, child −17 B. Ids and checks: predicted +0.3–0.5 KB
  start, +0.1 KB program and child, no file; read on #1877's branch (its ADR-0622 row): start
  +1085 B, until built +2039 B, child +196 B, no file. No new request, `import()` or await.
- Proof first: `tests/integration/packed/no-coi-frontend-build.spec.ts`, run by the `packed` step
  over `tests/integration/fixtures/no-coi-frontend-build-consumer` (Vite, packed tarballs, no
  COOP/COEP): compose, apply the published producer's snapshot of the scenario's project (the
  bench's, its lock's registry vendored), write its files, `runBin vite build`, `dist/` byte-equal
  to Node's, `install` refused naming 'npm-install'. Committed red, `test.fail()` set only when the
  host build cannot resolve one of §3's three names, or when every step passed (then the lane reds);
  the PR publishing the ready set removes both marks.
- sdk gains a `@riftydev/workbench` dependency (rifty is workbench's upper tier); a stock no-COI
  host already installs it.
- shell's own `./exec-commands` entry: a host loading shell's `dist` unbundled gets 2 more files at
  `child-commands`' stage (constraint 2; zlib's precedent, the manager's to accept); bundled, same
  (predicted).
- Weak spots, as told the user: about 20 new sdk subpaths (§3–4 name 29, `no-coi/git` among them);
  "twins" is jargon to an embedder; any other composition means writing four files; a host with
  `reportCompressedSize: false` pays zlib for nothing; a reload re-applies the snapshot; two page
  functions for one boot; "is net composed" means knowing which rows net backs.
- A drift between the stage files the owner is handed is caught at Worker start or the first
  program, not at build; a landing failure comes after ready; a Worker entry that starts its child realm with another module
  than the owner's `child` is not caught (#1877's ADR-0622 row).
- Hard to take back: the ids (hosts' code, error texts), the subpath names, the four-stage-file
  contract, the report rows' shape.
