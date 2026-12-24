---
kind: epic
status: draft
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

<!-- Bytes: main 7fc96c152 (`pnpm bench:no-coi-build`, raw: a81072fa0:perf/no-coi-build-baseline.json; its gitSha
differs from main in no file of packages/). Times: one reading on 1051f1db3, 2026-12-17, machine's load
not recorded (raw: 72ca5423a:perf/no-coi-build-baseline.json):
I1 — false only as the scenario states it: nothing composes a frontend-build sandbox. With the stock
sandbox the rest holds today, 22 of 22 runs on 1051f1db3 and both on 7fc96c152 (memory and OPFS): install and `vite build` finish,
`dist/` is byte-equal to Node's. Node's side ran esbuild 0.28.2 from the lockfile, rifty its
substitute 0.28.0 (no-COI recipe): equal here, no proof for other projects.
I2 — false: no set exists. The worker fetches, until the build ends, KB min: git 285.5
(isomorphic-git, @riftydev/git and the npm packages only they import), shell 136.7, vm + QuickJS
glue 82.5, WASI 16.8, worker_threads 14.0.
Whether the build needs one of them is proven only by taking it out.
I3 — nothing to compare yet; the full sandbox's side (localhost medians, ms, memory / OPFS): boot
306 / 359, install 3889 / 5308, build 6216 / 5641.
I4 — false: no composition to be equal to. Importing runtime-js registers every builtin it has
(`builtins/index.ts` calls `ensureRuntimeJsBuiltinsRegistered()` at load) and the worker entry calls
`registerNetBuiltins()`, so all of them are linked statically.
I5 — false: a builtin left unregistered fails on import, not on use. runtime-js module loader without
`@riftydev/net/register-builtins`: `require('node:http')` → `ModuleLoadError` MODULE_NOT_FOUND
"Built-in 'node:http' is not implemented"; `require('http')` → "Cannot find module 'http'".
I6 — false: `tools/checks/client-bundle-budget.mjs` caps four start graphs (main, sw, generic,
toolchain), no set and no bytes fetched after ready. On 7fc96c152: 1652.0 KB min / 538.3 gzip before
ready, 2226.7 / 717.3 until the build ends.
Snapshot route, 2026-12-18, 84b77f765 (main 99ea1ba5d + the route in the bench; raw:
3c73d40b0:perf/no-coi-build-baseline.json, schema 2). Snapshot: `produceDependencySnapshot`, frozen, Brotli
11905.3 KB served with `Content-Encoding: br` (packages/workbench/README.md; raw gzip 21918.4), the
embedder's data, counted apart. I1 — with the stock sandbox it holds, memory and OPFS: apply and
`vite build` finish, `dist/` byte-equal to Node's, no npm request. I6 — 1706.2 KB min / 555.3 gzip
before ready, 1891.3 / 618.0 until built; the install route 1887.1 / 615.4 until built: the snapshot
route fetches the installer too, pulled by apply (backlog
distribution/no-coi-snapshot-route-fetches-installer.md). Until built, install route, against
7fc96c152: −339.6 KB, from main meanwhile (isomorphic-git, shell commands, git, pako and QuickJS no
longer fetched); before ready +54.2.
I1 also held in all 20 timed runs of each route on 7bf3d9c83 (main 26ed5d4a3 + the route; raw:
perf/no-coi-build-times-7bf3d9c83.json). I3, the same 5 rounds, load average 8
rising to 47, localhost medians ms, memory / OPFS: boot 314 / 389, apply 5592 / 7329, build 7234 /
7110; install route: install 2235 / 7335, build 6995 / 10180. Every apply/install pair's ranges
overlap; on 9d48ac445 (raw gzip, load not recorded; raw: perf/no-coi-build-times-9d48ac445.json)
localhost apply took longer than install
(backlog distribution/no-coi-snapshot-apply-slower-than-install.md). -->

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
  process, a preview), throws an error naming the capability to add. Where Node's own function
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

## Decisions

- Coarse capabilities first; a single module may be offered separately, or in a lighter named
  variant, only where that saves much size (user, 2026-12-17: «крупные возможности в приоритете,
  модули и возможно их качество, если это значительно влияет на размер»). Agent's bar: 20 KB
  min in the frontend-build set. What a variant drops throws by name (I5).
- An absent module imports and fails on use (user, 2026-12-17: ok) — Vite imports `http` for
  a plain build. Partly supersedes ADR-0443 §2; the ADR comes with that PR.
- PR #760 is a source of ideas and code for small PRs, closed when this goal is done (user,
  2026-12-17).
- Taken by the manager, 2026-12-17, the user may overturn:
  - «минимальный размер» is counted in bytes fetched until the build ends; code of an uncomposed
    capability is also absent from the artifacts (Outcome). User, 2026-12-18, on bytes until the
    build ends: «и стартовый набор смотрим и финальный» — before ready and until built, both.
  - OPFS storage is the embedder's choice beside the set. The smallest set, the one I2 speaks of, runs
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
- git is a capability of its own beside shell. Weak spot: a host with shell and git names two
  capabilities (user, 2026-12-24: «ок»). A shell without it answers `git` with the I5 error
  (manager, 2026-12-17).
- The scenario starts from a dependency snapshot; `npm install` is an optional capability, measured
  as its own route (user, 2026-12-18: «в сценарии install опционален. Хочется чтобы был минимальный
  размер при работе из снэпшота с зависимостями»).
- "Builds" is `vite build`. Dev server, HMR and preview come with the server capability.
- rejected route: runtime flags — violates Outcome (the code still ships).
- rejected route: a second, smaller worker beside the stock one — violates I4.
