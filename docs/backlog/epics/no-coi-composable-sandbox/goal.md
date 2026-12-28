---
kind: epic
status: ready
title: Composable no-COI sandbox — take only the capabilities the program needs
created: 2026-12-17
value: A page without cross-origin isolation builds a real Vite project in a sandbox holding only what that build uses
user_story: As a developer embedding rifty in an ordinary page, I want to take only the sandbox capabilities my scenario needs, but today every no-COI sandbox ships the whole Node surface and grows with each fidelity fix
tier: robust
---

## Outcome

The embedder composes a no-COI sandbox from coarse capabilities (npm install, child
processes, server and preview, network, `vm`, WASI, threads, shell, git, OPFS storage) over a base
that is always present. What is not composed is not in the bundle. The full sandbox is the
same composition with everything in it. A ready "frontend build" set covers the scenario.

User, 2026-12-17: «в noCOI реальный проект на vite собирается и песочница под этот кейс имеет
минимальный размер, без компромисов по скорости и жестких компромисов по архитектуре».

## User scenario

On a page without COOP/COEP, with rifty from its published packages and the page's own
bundler: compose the frontend-build sandbox, apply the dependency snapshot of a real project (Vite 7,
React, TypeScript, `@gravity-ui/uikit` and a few ordinary frontend libraries; made from its lockfile
by the producer rifty publishes) through the public SDK, write its sources, `vite build`, read
`dist/`. Same files as Node gives. `npm install` in place of the snapshot is optional, a capability
of its own.

User, 2026-12-18: «в сценарии install опционален. Хочется чтобы был минимальный размер при работе из
снэпшота с зависимостями».

## Invariants

<!-- Evidence on main 2d9663c8f7, 2026-12-28 (read there: the specs and fixtures named, ADR-0622, the map).
"No-COI lane": `playwright.no-coi.config.ts`, chromium, green in 2d9663c8f7's merge-group run 52204010467. "The
set": the frontend-build set's fixture composition, from sources (`tests/no-coi/fixtures/no-coi-frontend-build-start.ts`
with its program and child modules: base + child processes + threads + zlib; readline, web streams, vm, WASI, net,
Node's fetch and the shell absent; no installer, project command or OPFS; twin preparation's absence), entries
`no-coi-frontend-build-worker.ts`, `-no-zlib-worker.ts`, `-command-worker.ts` (#1658), its service worker
`no-coi-frontend-build-sw.ts` (lifecycle and the sync-fs bridge, no preview routing; #1657); no published entry
composes it (map item 7).
I1 — true only for part. The set applies a snapshot of a Vite 7 project and `runBin vite build`s it, memory, no
registry, `dist/` byte-equal to Node's: `tests/no-coi/no-coi-frontend-build-set.spec.ts` › "the frontend-build set
builds a Vite project from its snapshot as Node does; its owner requests no left-out capability" (PR #944; set cut
down by #963, #964, #967, #968, #969, #983, #998, #1071, #1619). Its baker's registry answers the packages rifty never
downloads metadata only (`@napi-rs/lzma-linux-x64-gnu` among them), anything else 404 (`frontend-build-snapshot.ts`).
Not shown on the set: the scenario's project in its spec (that spec builds `vite-trees/vite7-npm`, whose one dependency
is `vite` 7.3.8, four sources, no React), composition through the public SDK, published packages and the page's own
bundler, OPFS, the install route. The scenario's project, composition, packages and bundler are in the e2e added with
this note: `tests/integration/packed/no-coi-frontend-build.spec.ts` builds the bench's project
(`tools/perf/no-coi-build/project`: React, TypeScript, `@gravity-ui/uikit`, Vite 7.3.6; its lock vendored in
`registry/no-coi-build`, Node's `dist` recorded against the same registry, `frontend-build-bench-node-dist.mts`),
`test.fail`, red because the host's Vite build cannot resolve `@riftydev/sdk/no-coi/*` (ADR-0707); the snapshot, made
by the packed producer from that registry, is made before that build, so it holds in CI. Throwaway (PR #1874, run
twice, by its author and its reviewer): the worker and the service worker imported from the set's fixtures, sources,
and the page on the packed root `createSandbox` with `requireCrossOriginIsolation: false`: every step passes, `dist/`
byte-equal. Not shown by it: `createNoCoiSandbox`, a published worker entry and service worker, their code from
`dist`. Stock on the bench's project: `pnpm bench:no-coi-build run --runs 0` on dc553468d0 (a commit of #1706, in main;
its later code emits the same bytes), both routes, memory
and OPFS, built, `dist/` byte-equal to Node's, npm requests 0 / 167 (ADR-0622 2026-12-26); 1d68cb235's producer
refusal no longer stops it.
I2 — false. Owner rows of the set spec (I1's row, its steps): the owner requests no file of net, shell, OPFS storage,
vm, WASI, npm installer, fetch, readline, web streams or twin preparation, and none of zlib in the set without zlib —
requests. Artifacts, from sources: `tests/integration/no-coi-set-artifacts.test.ts` (node lane; #1658, ADR-0622
2026-12-26), esbuild with `splitting` over each set entry, both realms, every emitted file, by the set's table
(`frontend-build-set-capabilities.ts`): the set and the set without zlib emit no source of an uncomposed capability;
the set with the project command still emits net and the installer (pinned). Not judged: a `packages/<name>/src` file
no pattern names, a third-party package's further files, git (no pattern); no row over published `dist` or by
Vite/Rollup (map item 7). Taking one out reds the scenario: no row on the scenario's project. zlib has one on
`vite7-npm` (› "the frontend-build set without zlib, Vite's default config: the build fails at zlib.gzip naming the
capability, after writing dist, as Node's would"); child processes and threads have none.
I3 — false: no reading shows it (not measured). The bench has no set, so set against full on one commit: no reading. Against each PR's own base:
the rule is `tools/perf/no-coi-build/README.md` §"Not slower"; series recorded in the map for #997 (K1), #1034 (S1),
#1081 (S3) (item 2) and readline's cut (U3, item 7; boot only), not slower; #927 (item 2): fast-4g snapshot apply
1.03 (quartiles 1.03–1.06), localhost later children 1.00 (0.95–1.06), "more pairs" under that rule, no verdict
(PR #927 §Speed); #1071, #1619, #1658, #1657, #1706, #1707: no speed reading in the map or their PR bodies (#1706
leaves its pairs to the manager); other PRs of this goal: unchecked. Against the pre-epic code (72ca5423a /
1051f1db3): not yet measured.
I4 — true only for part. One core per realm, stock its composition with every part: the owner
(`no-coi-toolchain-owner.ts` → `no-coi-owner-core.ts`, PR #952, ADR-0622); the child (`installNoCoiChildWorker(composition)`,
runtime-js: stock's `no-coi-child-entry.ts` is its list and the call, the set's child module the same with its own;
#1706); the service worker (lifecycle and ping, preview routing, the sync-fs bridge as parts, `./sw` composing all
three; #1657). The no-COI specs that open the stock sandbox pass on it (no-COI lane). Written twice: the Worker
entry's dispatch (child name, storage mark, the owner's import) in `no-coi-toolchain-worker.ts` and the set's start
module (map item 6), and the copies differ: since f9a40be0b5 (ADR-0694) stock's puts the engine's `SharedArrayBuffer`
on the global first, owner and child; the set's start module does not, so a program on the set has no
`SharedArrayBuffer` and nothing names a capability (read, not run).
I5 — true only for part. By name on use, no-COI lane: Node modules — `no-coi-uncomposed-module.spec.ts` › "an
uncomposed module imports, links by name and throws by name on use" (net; PR #936, ADR-0621) and its set rows
without vm, WASI and net / net / zlib / Node's fetch / the shell / readline / web streams, `no-coi-uncomposed-zlib.spec.ts`;
promises — `vm.measureMemory()` and `promisify(execFile)` rows there, `packages/io/src/absent-builtins-node.test.ts`
(map item 4); `npm run` and npm install — `no-coi-owner-composition.spec.ts` › "a composition without the installer
and the project command refuses them by name; base ops work", › "npm install in a project command without the
installer exits 1 naming it"; storage — same spec › "without OPFS storage: omitted and preferred run in memory and
say so, required rejects naming it; …"; a child process's `sh` — `no-coi-uncomposed-module.spec.ts` › "the
frontend-build set without the shell: …"; a preview — same spec › "the frontend-build set without net: startBin
refuses before it claims; …", › "a composition with net beside a service worker without preview routing: …" (#1657,
the page's preview seam naming 'net'); a native package needing a twin — `no-coi-frontend-build-set.spec.ts` › "the
frontend-build set without twin preparation: …" (#1071). Global `WebSocket`, `CloseEvent`, `MessageEvent`: the
base's in every composition, the set's as stock's (`no-coi-uncomposed-module.spec.ts` › "the frontend-build set's
global WebSocket is stock's: …", #1707); in a set without net a socket's egress is stock's, a loopback socket reaches
the real machine, not the sandbox (`backlog/net/global-websocket-loopback` owes it a refusal naming 'net').
False: no no-COI toolchain sandbox composes without child processes or threads; a packed runtime Worker
without them, on a page without COOP/COEP, runs and throws by name on use of the module (`builtin-lists-proof.mjs`
› `provePackedBuiltinLists`, PR #887, absences PR #936; unit rows `packages/runtime-js/src/builtins/groups/absent.test.ts`);
the child-process way in on a composition without them has no row; no composition has a shell without git, and no source
under `packages/*/src` names a 'git' capability (PR #1877 adds the id). "No read yields a value Node would not
give": rows for the members those specs read; the whole read surface unchecked.
I6 — false. `tools/checks/client-bundle-budget.mjs` caps stock artifacts (main, sw, generic, the toolchain start
set and start set + runner), packed, in CI; no set row, no bytes fetched until built. No row on main prints the set's
bytes (the set spec and `no-coi-set-artifacts.test.ts` list source paths; the bench measures stock). Last absolute
reading, before ready: map item 2, S3 (PR #1081): stock start set 205942 B min (bench `--runs 0`, bedd63778); the
set's 161850 (method and commit not recorded in S3); later rows (ADR-0622, map items 5–7) record each PR's delta and
files per stage only.
status ready: README §FIT 5 — the scenario on the public composition as an executable e2e, committed red and marked
expected-failure (map item 3's condition): `tests/integration/packed/no-coi-frontend-build.spec.ts`, added with this
note, run by CI's `packed` step, the scenario's project (the bench's), composition, packages, bundler and `dist`
(I1). §FIT 6: `## Challenge` (2026-12-17) reused, outcome and route unchanged; the 2026-12-28 decisions choose among
item 7's forks. §FIT 7: `## Challenge` › final check 2026-12-28, 8 problems, and its second pass, none open. The user's confirmation of
what the manager took (Decisions) is given: 2026-12-26, «ок».
Pre-epic reading, as recorded 2026-12-17/18 (the invariants and the map compare with it). Bytes: main 7fc96c152
(raw: a81072fa0:perf/no-coi-build-baseline.json; its gitSha differs from main in no file of packages/). Times: one
reading on 1051f1db3, load not recorded (raw:
72ca5423a:perf/no-coi-build-baseline.json). Stock sandbox, install route: 22 of 22 runs on 1051f1db3 and both on
7fc96c152 (memory, OPFS) built, `dist/` byte-equal to Node's; Node's esbuild 0.28.2 from the lock, rifty's
substitute 0.28.0: equal here, no proof for other projects. Fetched until built, KB min: git 285.5 (isomorphic-git, @riftydev/git and the npm packages only
they import), shell 136.7, vm + QuickJS glue 82.5, WASI 16.8, worker_threads 14.0; whether the build needs one of
them is proven only by taking it out. 1652.0 KB min / 538.3 gzip before
ready, 2226.7 / 717.3 until built. Localhost medians, ms, memory / OPFS: boot 306 / 359, install 3889 / 5308, build
6216 / 5641. Snapshot route, 84b77f765 (main 99ea1ba5d + the route; raw: 3c73d40b0:perf/no-coi-build-baseline.json,
schema 2): snapshot frozen, Brotli 11905.3 KB served with `Content-Encoding: br` (raw gzip 21918.4), the embedder's data, counted apart; built, `dist/`
byte-equal, no npm request, memory and OPFS; 1706.2 KB min / 555.3 gzip before ready, 1891.3 / 618.0 until built;
install route 1887.1 / 615.4 until built (the snapshot route fetched the installer too: backlog
distribution/no-coi-snapshot-route-fetches-installer.md); install route until built against 7fc96c152 −339.6 KB, from
main meanwhile (isomorphic-git, shell commands, git, pako and QuickJS no longer fetched), before ready +54.2. 20 timed runs of each route on 7bf3d9c83 (main 26ed5d4a3 +
the route; raw: perf/no-coi-build-times-7bf3d9c83.json) all built; the same 5 rounds, load average 8 rising to 47, localhost medians ms,
memory / OPFS: boot 314 / 389, apply 5592 / 7329, build 7234 / 7110; install route: install 2235 / 7335, build
6995 / 10180; every apply/install pair's ranges overlap; on 9d48ac445 (raw gzip, load not recorded; raw: perf/no-coi-build-times-9d48ac445.json) localhost apply
took longer than install (backlog
distribution/no-coi-snapshot-apply-slower-than-install.md). -->

- I1. The scenario completes, from the snapshot and, with install composed, after `npm install`;
  `dist/` is byte-equal to real Node's for the same lockfile.
- I2. The frontend-build set is minimal: taking out any one of its capabilities reds the
  scenario, and no code of an uncomposed capability is in its artifacts.
- I3. Boot, snapshot apply, install and build of the scenario are not slower than the full
  sandbox's on the same commit; no PR of this goal makes either slower than its own base; at the
  end neither is slower than the pre-epic code, rebuilt on the same machine from 72ca5423a (the
  bench on the packages of 1051f1db3; snapshot apply, which that bench does not run: the bench that
  measures it, on the same packages). No check the full sandbox makes is skipped to get there.
- I4. One implementation: the full sandbox is the same code composed with everything, and
  every existing no-COI spec passes on it unchanged.
- I5. Using anything uncomposed, by any way in (a Node module, `npm run`, storage, a child
  process, a preview), throws an error naming the capability to add. What the browser's own APIs give a
  program under names and members Node does not have is not this invariant's: the browser's surface, not
  Node's (the browser's streams by `navigator.storage`, by the kept host fetch, by the browser names the
  toolchain Worker keeps: map item 7, ADR-0675 §6). Where Node's own function
  returns a promise, the error is that promise's rejection. Importing an uncomposed Node
  module still works; a member that is a function in Node can be read, and calling or constructing
  it throws naming the module, the member and the capability; any other member throws on read. No
  read of it yields a value Node would not give, bar (ADR-0621 §2) a function's source text and
  `[[Prototype]]`, a lazy accessor's getter `name`, a function Node shares with a global not being that global, and an accessor
  where Node has data for a name whose read throws. Storage without OPFS:
  omitted or `preferred` runs in memory and reports it, `required` throws.
- I6. The set has its own byte budget in CI on the snapshot route, both budgeted: bytes before
  ready, and all rifty bytes fetched until the build ends.

## Challenge

challenge: 2026-12-17 — 7 problems (one fresh read-only critic over goal, map and the bench's
evidence, not the user's full conversation; the facts below were checked against the code)

1. user — cheaper route not considered, load on first use: shell + git (306.0 KB min) arrive at
   install because `glue/npm-shell-command.ts` takes `shellCommandExitCode` from the shell barrel;
   moving that import plus lazy QuickJS "should remove about 387 KB for every embedder with no
   composition API" (read from the import graph, not built). Does «минимальный размер» mean bytes
   fetched, or also bytes shipped? Taken: Decisions. Correction: with the npm packages only git
   imports, shell + git are 421.6 KB min and the saving about 500 KB.
2. user — does the set survive a page reload? The scenario passes in memory too, so I2 forces OPFS
   out of the set; then a reload reinstalls (25–30 s, 21.2 MB on `fast-4g`). Taken: Decisions.
3. user — does `npm run build` work in the set? `project.run()` goes through `Shell`, which I2 drops
   while the scenario uses `runBin`. Taken: Decisions.
4. agent — I3 compares only with the full sandbox on the same commit: a slowdown common to both
   passes, and no noise rule is named (five identical runs spread 1.3–1.7×). Taken: I3; the pass
   rule is in `tools/perf/no-coi-build/README.md`.
5. agent — I5 also meets ADR-0443 §1 ("cannot supply"; rifty supplies `http`) and ADR-0348 §2 (no
   speculative export table); Vite links `STATUS_CODES, createServer, get` from `node:http` by
   name, so an absent module needs its export names. For the ADR of map item 4.
6. agent — the I4 evidence was overstated: fixed above.
7. agent — the I2 figure for vm + QuickJS left out two groups: fixed above.

final check: 2026-12-28 — 8 problems (README §FIT 7: one fresh read-only reviewer, Claude Opus 5.6, over goal, map,
ADR-0707 and the evidence they cite, with the user's words as recorded here; each finding checked against its
evidence)

1. agent — the acceptance carrier builds `vite7-npm` (only `vite`), not the scenario's project (React, TypeScript,
   `@gravity-ui/uikit`, …: the bench's); I1's "not shown" omitted it. Resolved by moving the carrier (c0b809ab56): it builds
   `tools/perf/no-coi-build/project` from a vendored registry of its lock; I1 and map item 3 say so.
2. agent — I4: the set's Worker entry lacks stock's `SharedArrayBuffer` (ADR-0694). Recorded in I4; left in map item 7.
3. agent — ADR-0707 §6 named no row for wasi, git, opfs, and a `child_process.spawn` sh row that does not exist. Fixed
   there.
4. agent — map item 7's bullets on net↔fetch, web streams' lists and the absences' home predate ADR-0707. Fixed
   there; the open question on shell's core in the start set is outside this edit's items (left for its owner).
5. agent — I3's evidence read "not measured", not false. Fixed above.
6. agent — the rejected cheaper route (load on first use, Challenge 1) had no `rejected route` line. Added
   (Decisions).
7. agent — I1 called dc553468d0 #1706's head (it is e5977173ca). Fixed above.
8. agent — "about 20 new subpaths" told the user; ADR-0707 §3–4 named 28 (29 since PR #1874's review). Noted beside
   the weak spot and in ADR-0707.

second pass: 2026-12-28 — the carrier moved to the bench's project and the evidence, ADR-0707 and the map changed after
the final check, so two fresh read-only reviewers (Claude Opus 5.6, GPT Astra 6.3; PR #1874's review) read all three
again at b85761bae9. The 8 above: closed. New, all agent's, each checked against its evidence and fixed where it stood:

1. I2 counted zlib's row as the scenario's: it builds `vite7-npm`. Map item 7 now owes all three capabilities a row on
   the scenario's project.
2. ADR-0707: a child realm started with another module than the owner's is not caught; `no-coi/git` has no code of its
   own until the shell composes without git; the rows of absent child processes were not named.
3. map: item 3 said the snapshot is proven (it is made; `dist` proves it) and "nothing refused" (the install probe is);
   item 7's requests for `createExecChildCommands` and its service worker's preview routing predated the
   design's build and #1657.

## Decisions

- Coarse capabilities first; a single module may be offered separately, or in a lighter named
  variant, only where that saves much size (user, 2026-12-17: «крупные возможности в приоритете,
  модули и возможно их качество, если это значительно влияет на размер»). Agent's bar: 20 KB
  min in the frontend-build set. What a variant drops throws by name (I5).
- An absent module imports and fails on use (user, 2026-12-17: ok) — Vite imports `http` for
  a plain build. Partly supersedes ADR-0443 §2; the ADR comes with that PR.
- PR #760 is a source of ideas and code for small PRs, closed when this goal is done (user,
  2026-12-17).
- Taken by the manager, 2026-12-17; the user's answers of 2026-12-18 and 2026-12-26 in each, on what they
  quote:
  - «минимальный размер» is counted in bytes fetched until the build ends; code of an uncomposed
    capability is also absent from the artifacts (Outcome; user, 2026-12-26: «ок»). User, 2026-12-18, on bytes until the
    build ends: «и стартовый набор смотрим и финальный» — before ready and until built, both.
  - OPFS storage is the embedder's choice beside the set (user, 2026-12-26: «ок»). The smallest set, the one I2 speaks of, runs
    in memory; adding storage keeps the project across a page reload. Both are measured. User,
    2026-12-18: «ок если что-то значительно экономит».
  - The set runs tools with `runBin`. `npm run <script>` needs the shell capability and is measured as
    its own line. User, 2026-12-18: «ок».
- readline is a capability of its own (`readline`; in `main` since PR #998). Weak spot: a build
  plugin that prompts in the terminal or calls `FileHandle.readLines()` fails on the frontend-build
  set with an error naming the capability (user, 2026-12-23: «ок по всем пунктам»).
- Node's fetch is a capability of its own (`fetch`, apart from `net`; in `main` since PR #983). Weak
  spot: a plugin that downloads something fails on the set the same way (user, 2026-12-23: «ок по
  всем пунктам»).
- I3 also holds against each PR's own base and the pre-epic code. Weak spot: pace — a series of
  measurements holds the machine about three hours while `main` moves on (user, 2026-12-24: «ок»).
- I5 covers every way in, not only Node modules. Weak spot: a little refusal code stays in the set
  (user, 2026-12-24: «ок»).
- What the browser's own APIs give a program under names and members Node does not have is not I5's:
  the browser's surface, not Node's. Hiding browser-only names lives in
  `backlog/runtime-js/guest-browser-only-globals` and `backlog/runtime-js/browser-host-guest-navigator`. Weak spot: code
  written for the browser can use streams in a set that has none of Node's (user, 2026-12-26: «ок»).
- git is a capability of its own beside shell. Weak spot: a host with shell and git names two
  capabilities (user, 2026-12-24: «ок»). A shell without it answers `git` with the I5 error
  (manager, 2026-12-17; user, 2026-12-26: «ок»).
- The scenario starts from a dependency snapshot; `npm install` is an optional capability, measured
  as its own route (user, 2026-12-18: «в сценарии install опционален. Хочется чтобы был минимальный
  размер при работе из снэпшота с зависимостями»).
- tier: robust — every reachable axis × operation has an honest outcome and a fault test (backlog README
  §Tier): transparent fallback, visible correct degradation or loud throw, never wrong bytes/provenance, a hang
  or trusted torn state (`docs/process/rules/fault-classes.md`) (user, 2026-12-26, asked to confirm the tier:
  «По цели - ок»).
- The public composition entry lives at `@riftydev/sdk/no-coi/*`; capability ids stay as they are
  (`child-process`, `worker-threads`, `readline`, `web-streams`, `vm`, `wasi`, `zlib`, `net`, `fetch`, `shell`,
  `git`, `npm-install`, `native-twins`, `opfs`); the set is `frontend-build` (ADR-0707). Weak spots: about 20 new
  subpaths in the SDK (ADR-0707 names 29); "twins" is jargon to an embedder (user, 2026-12-28: «ок по всему»).
- The ready set: one published worker entry the host imports in one line, as for stock, plus the building blocks
  for any other composition; zlib in by default; storage memory by default. Weak spots: any other composition means
  writing four files; a host with `reportCompressedSize: false` pays zlib for nothing; a reload re-applies the
  snapshot (user, 2026-12-28: «ок по всему»).
- The page: a separate `createNoCoiSandbox` takes the page's part (`preview`); the root `createSandbox` does not
  change. Weak spot: two page functions for one boot (user, 2026-12-28: «ок по всему»).
- Reports: the existing Node-feature rows turn `throwing`, plus one row per absent capability that has none. Weak
  spot: an embedder asking "is net composed" must know which rows net backs (user, 2026-12-28: «ок по всему»).
- "Builds" is `vite build`. Dev server, HMR and preview come with the server capability.
- rejected route: load on first use without a composition (Challenge 1) — violates Outcome (what is not composed is
  not in the bundle; artifacts too, user 2026-12-26).
- rejected route: runtime flags — violates Outcome (the code still ships).
- rejected route: a second, smaller worker beside the stock one — violates I4.
