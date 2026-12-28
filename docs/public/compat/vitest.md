# Compatibility matrix — vitest

Hand-maintained public claim surface for `vitest run` inside the rifty browser shell. The claim is
exactly **vitest 4.1.11 on Vite 8.4.1** (the playground's Vite 8 default, ADR-0592); vitest 3 has a
row of its own. It is run through the installed `.bin/vitest`, COI only (without COI: Vitest 5 and 4 on Vite 7, see that section); rows cite an end-to-end fixture whose expected lines, counts and
exit codes come from the same project on Node v24.16.0 / npm 11.17.0 (re-recorded on 8.4.1
2026-12-09). Until 2026-12-09 the claim was vitest 4.1.11 on Vite 8.0.16 (see "Other versions").

**Manifest precondition.** Pin Vite with `"overrides": {"vite": "8.4.1"}` (npm spelling; the rifty
`"vite@<version>"` spelling is proven only at 8.0.16, nightly) or install from an npm-authored `package-lock.json` that records
`node_modules/vite` at 8.4.1. Vite 8.4.1's `lightningcss ^1.33.0` installs through the lightningcss
range twin (`lightningcss-wasm`, `lightningcss.md`), which only COI admits: without COI `npm install`
is refused (`Not implemented: lightningcss.version`). `devDependencies: {"vitest": "4.1.11"}` alone
lets vitest's `vite` edge (`^6.0.0 || ^7.0.0 || ^8.0.0`) resolve the latest Vite (8.4.2 on
2026-12-09): in COI `npm install` installs it, and vitest on it is not claimed. Start from a tree
without `node_modules/vite`; re-pinning over an installed Vite is not claimed.

**Exact-version ceiling.** Every supported row is proven only at this pin (`AGENTS.md` §Fidelity), so it
reads ⚠️; the Node process contracts row is parity-proven independent of the vitest version.

Legend: ✅ implemented and tested · ⚠️ partial / known caveat / exact-version ceiling · ❌ not implemented (throws
`NotImplementedError` or a named module-load ceiling).

| Feature | Status | Notes |
|---|---|---|
| `npm install` with the Vite pin | ⚠️ | COI. One `node_modules/vite` at 8.4.1 (none nested) satisfying vitest's `vite` edge, matching lock entry, `@rolldown/binding-wasm32-wasi` (1.3.4), `lightningcss@^1.33.0` → `lightningcss-wasm@1.33.0` shadow substitution (the range twin); exit 0 |
| `vitest.config.ts` | ⚠️ | The TypeScript config is loaded and honoured: only its `include` glob is collected; a test file outside it is not run |
| TypeScript source and test files | ⚠️ | `.ts` modules are transformed and run; a failure points at the original `file:line:column` with Node's code frame |
| `vitest run` default reporter | ⚠️ | Per-file and per-test lines, the failing test's assertion message and `- Expected`/`+ Received` diff, `Test Files`/`Tests` counts as on Node; exit 1 with a failing test, 0 when all pass |
| `npm test` (`"test": "vitest run"`) | ⚠️ | Same results and exit codes as `vitest run` |
| `--reporter=verbose` | ⚠️ | One line per test with the failure reason, same counts and exit codes |
| `--pool=forks` (default) | ⚠️ | Test files run in a forked Node child (`serialization: 'advanced'`, piped stdio) |
| `--pool=threads` | ⚠️ | Test files run in a `worker_threads.Worker` (stdout/stderr streams); same results and exit codes as `forks` |
| Node process contracts vitest depends on | ✅ | A live `Worker`/ref'd `MessagePort` keeps the process running; `uncaughtException`/`unhandledRejection` handlers, the `exit` event and `process.exit()` honouring `process.exitCode` behave as on Node |
| Loading the vitest 4.1.11 tree | ⚠️ | CLI, config bundle and pool workers load every module on the claimed path — no link-time `SyntaxError`, `ModuleLoadError` or loader ceiling; members the browser cannot provide throw a named `NotImplementedError` only on unclaimed calls |
| `environment: 'jsdom'` without COI | ⚠️ | As Node with vitest 5.1.2, vite 7.3.6 and jsdom 31.3.0 (`tests/no-coi/no-coi-shared-memory.spec.ts`), requests to the project's servers too, and slow: 14–18 s before each test file on the built packages (AMD 9950X, 2026-12-27; Node 0.7 s), nearly all in loading jsdom, where each look at a file is a request to the page's service worker. Two files or more also get vitest's advice on a slow environment |
| `environment: 'jsdom'` | ⚠️ | As Node with vitest 5.1.2 and jsdom 31.3.0, both pools: React with Testing Library, scripts of the page, snapshots, the place and difference of a failed test (`tests/browser-unit/jsdom.spec.ts`); vitest 4.1.11 with jsdom 30.0.1 (`vitest-run.spec.ts`). The page shares its built-in classes with the test: with `const page = globalThis.jsdom.window`, `page.eval('[]') instanceof Array`, `expect(page.eval('[]')).toStrictEqual([])` and `expect(page.eval('new Set([1])')).toEqual(new Set([1]))` hold (Node: they do not), and a page that changes one, `Array.prototype.x = 1`, changes it for the test too (Node: not). Requests to the project's servers, from the test and the page (`fetch`, `XMLHttpRequest`, `JSDOM.fromURL`, `resources: 'usable'`), are as Node's (the same spec). ❌ `XMLHttpRequest` to a host outside ends in `error` with status 0 unless the host names `Access-Control-Allow-Origin` in `Access-Control-Expose-Headers`: the browser hides that header, and jsdom checks it (`backlog/net/npm-undici-client`). ❌ A page script in strict code that writes a name nobody declared throws `ReferenceError`, as in a browser (Node with jsdom 31: it makes the property); one that writes a name only an ordinary prototype of the global has makes the property (Node: `ReferenceError`) |
| `environment: 'happy-dom'` | ⚠️ | As Node with vitest 5.1.2 and happy-dom 21.0.4, both pools: React with Testing Library, forms, storage, observers, snapshots, the place and difference of a failed test, `fetch` and `XMLHttpRequest` to a server the test starts, `node:http`, `node:fs` and timers with the page's `URL` and `AbortSignal` (`tests/browser-unit/happy-dom.spec.ts`); happy-dom 20.0.0: the pinned project's tests pass (`vitest-run.spec.ts`). The stack of a refused or closed connection that happy-dom prints names rifty's files (Node: `node:net`). ❌ `fetch` and `XMLHttpRequest` of the page to an outside `https:` host: happy-dom sends its own certificates, `Not implemented: node:https.cert` (`backlog/net/https-request-tls-options-dropped`) |
| Mocks of the project's files (`vi.mock('./file')` with a factory or without, `vi.doMock`, `vi.importActual`) | ✅ | As Node with vitest 4.1.11, pools `forks` and `threads` (`vitest-run.spec.ts`); 3.2.7, 4.1.12 and 5.1.2 by hand, 2026-12-28, `vi.hoisted` and `__mocks__` with 3.2.7 and 4.1.12 |
| Request mocks (msw 2, nock 13 and 14) | ⚠️ | As Node with vitest 5.1.2, msw 2.15.0, nock 13.5.6 and 14.0.17: `http.request`, `fetch` and axios answered by the mock, unhandled requests reach the server or are refused as configured (`tests/browser-unit/request-mocks.spec.ts`; `http.md`, "A request over a socket of the program's own"). msw 3 and nock 15 are not claimed |
| Coverage (`--coverage`, `@vitest/coverage-v8`) | ⚠️ | The table, `lcov.info` and `coverage-final.json` are Node 24.16.0's to the byte with vitest 4.1.11 in forks, threads and without isolation (`tests/browser-unit/coverage-v8.spec.ts`); without COI in forks on Vite 7, by hand 2026-12-28. Counts that differ: row "`inspector.Session`" in modules.md. `--pool=vmThreads` and `vmForks` as without coverage |
| Browser mode (`@vitest/browser-playwright`) | ❌ | `Not implemented: node:https.Agent` when Playwright loads and constructs its `https.Agent` subclass (an `http.Agent` subclass throws `node:http.Agent`, ADR-0464); no browser is launched from inside the browser |
| `--pool=vmThreads` / `--pool=vmForks` | ❌ | Exit 1, no test runs: `TypeError: SourceTextModule is not a constructor` in the pool's worker, after the line that names its startup flag (`rifty: --experimental-vm-modules: vm.SourceTextModule is not implemented`, ADR-0632) |
| Watch mode (`vitest` without `run`) | ⚠️ | Bare `vitest` typed in a terminal tab reads the terminal (a TTY, process.md "Terminal stdin is a TTY") and watches, as Node 24.16.0 under a PTY with a clean env: `DEV`, the passing run, `Waiting for file changes`; `h` prints the help, Enter reruns all, `q` exits 0 (`vitest-run.spec.ts`). Runs the Workbench or an agent start, and piped stdin, get a non-TTY stdin: bare `vitest` runs once, as Node with piped stdin (`vitest < empty-stdin`, exit 0). Not claimed: file-change reruns, the other keys (`p`, `t`, `f`, `u`, `w`, `b`), `--watch` (untested, no named ceiling on its path) |
| vitest 3.2.7, `--pool=forks` (default), `--pool=threads` | ⚠️ | `"vitest": "3.2.7"` alone, Vite 7 as npm resolves it: a TypeScript project's report, counts and exit codes as on Node (`tests/browser-unit/vitest-3.spec.ts`; 2026-12-27, before: no test ran, `MessagePort` was not a `node:worker_threads` member). `--pool=threads`: the same report, counts and exit codes (tinypool's `MessageChannel` for each run has its ends in two threads) |
| Other Vite / vitest versions, COI | ⚠️ | Not claimed. Vite 8.0.16 was the claimed pin until 2026-12-09 (every row above proven there); it is no longer in the gate, and its rolldown WASI binding (1.0.3) carries the declared rare build panic (`vite-command.md`, "rolldown WASI binding ≤ 1.3.3"). Vite releases requiring `lightningcss ^1.33.0` (8.2.0 and later) install in COI and fail `npm install` without COI with `Not implemented: lightningcss.version`; other Vite 7.x / 8.0.x / 8.1.x and vitest other than 4.1.11 and 3.2.7 are untested, install included |

## Without cross-origin isolation

| Feature | Status | Notes |
|---|---|---|
| Vitest 5 and 4 on Vite 7: `npm install`, `npm test`, `npx vitest run`, `--pool=forks` | ⚠️ | As Node 24.16.0 with vitest 5.1.2 and 4.1.12 on vite 7.3.8, output to a file: a TypeScript config, TypeScript tests, ES module and CommonJS packages, the place, code frame and difference of a failed test, exit 0 and 1 (`tests/no-coi/no-coi-vitest.spec.ts`). A program sees one CPU (process.md), so the test files run one after another, each in a worker that takes seconds to start; Vitest 5 then adds its advice on `isolate: false`. Name Vite in `package.json` (`"vite": "^7"`): alone, Vitest takes the newest Vite 8 |
| Vite 8 | ❌ | `npm install` refuses the newest (`Not implemented: lightningcss.version`, for its `lightningcss ^1.33.0`). Its Rolldown needs threads: Vite 8.0.16 installs, and `vitest run` exits 1 with `Not implemented: worker_threads.Worker` (`backlog/npm-client/rolldown-wasm-shared-memory-ceiling`). By hand, 2026-12-27 |
| `--pool=threads`, `--pool=vmThreads`, `--pool=vmForks` | ❌ | Vitest 5 exits 1 by name: `worker_threads.Worker` for the first two, `v8.setFlagsFromString` for `vmForks` |
| Vitest 3 | ❌ | Without COI `npm test` with Vitest 3 stops after its first file and waits for ever: 3.2.7 on Vite 7, its default pool `forks`; `vmForks` before the first. Its pool's child asks `process.memoryUsage()` for its answer after each test file, which throws without COI (process.md, ADR-0639); Vitest keeps the error for the end of the run, and the run waits for the answer. Node with such a `memoryUsage` hangs the same (`backlog/runtime-js/vitest-3-vm-forks-hangs`). `threads` and `vmThreads` exit 1 on `Not implemented: worker_threads.Worker`, so no `--pool` helps: take Vitest 4 or 5 on Vite 7 (the first row), or COI. By hand, 2026-12-27 |
| Vite 5 and 6, so Vitest 2 | ❌ | `npm install` refuses their esbuild: `Not implemented: esbuild.version` (`backlog/npm-client/no-coi-esbuild-older-ranges`). By hand, 2026-12-27 |

## Test Sources

- `tests/browser-unit/vitest-3.spec.ts` — vitest 3.2.7
- `tests/e2e/vitest-run.spec.ts` — the scenario in Chromium: install, failing and fixed runs on both
  pools, `npm test`, verbose, bare `vitest`, and every ❌ row's named throw
- `tests/e2e/npm-override-bare-version.spec.ts` — the npm-spelled and `vite@<version>` Vite override
  install (nightly, proven at `{"vite": "8.0.16"}`; the gate's 8.4.1 install replays an npm 11.17.0
  lock of `{"vite": "8.4.1"}`, `tests/registry-locks/e2e-vitest-4.1.11`)
- Worker / `MessagePort` keepalive: `tools/node-parity-runner/cases/worker_threads/handle-*.case.ts`,
  `worker-natural-exit.case.ts`, `worker-port-*.case.ts`; `tests/browser-unit/worker-handle-keepalive.spec.ts`,
  `tests/browser-unit/message-port-ref-keepalive.spec.ts`; `tests/e2e-prod/worker-threads-keepalive.spec.ts`
- Process lifecycle: `tools/node-parity-runner/cases/process/*-lifecycle*.case.ts`,
  `exit-lifecycle-child.case.ts`, `callback-throw-uncaught-child.case.ts`,
  `natural-exit-patched-process-exit.case.ts`; `tests/browser-unit/owner-node-process-lifecycle.spec.ts`
- Pools: `tools/node-parity-runner/cases/child_process/public-ipc-advanced*.case.ts`,
  `fork-exec-argv.case.ts`, `fork-stdout-pipe-process-stdio.case.ts`, `vitest-pool-shape.case.ts`;
  `cases/stream/pipe-process-stdio*.case.ts`; `cases/worker_threads/stdio-*.case.ts`,
  `exec-argv-*.case.ts`, `vitest-pool-shape.case.ts`; `cases/vm/run-in-this-context-offsets*.case.ts`;
  `tests/browser-unit/advanced-ipc.spec.ts`, `worker-stdio-exec-argv.spec.ts`, `vm-script-offsets.spec.ts`;
  `tests/e2e-prod/worker-stdio-exec-argv.spec.ts`
- Module loading: `tools/node-parity-runner/cases/path/posix-subpath-*.case.ts`,
  `cases/process/esm-named-members*.case.ts`, `cases/modules/builtin-loud-members-link.case.ts`,
  `cases/child_process/pool-worker-loud-members.case.ts`, `cases/modules/global-computed-key-*.case.ts`;
  `tests/conformance/modules/global-computed-key-guard*.test.ts`
- Without COI: `tests/no-coi/no-coi-vitest.spec.ts`; jsdom: `tests/no-coi/no-coi-shared-memory.spec.ts`
- jsdom: `tests/browser-unit/jsdom.spec.ts`, `tools/node-parity-runner/cases/vm/dont-contextify.case.ts`
- Request mocks: `tests/browser-unit/request-mocks.spec.ts`
- happy-dom: `tests/browser-unit/happy-dom.spec.ts`,
  `tools/node-parity-runner/cases/net/replaced-fetch-classes.case.ts`
- Ceilings: `tools/node-parity-runner/cases/vm/constants.case.ts`,
  `tools/node-parity-runner/cases/http/agent-shape.case.ts`, `packages/net/src/http/agent.test.ts`,
  `packages/runtime-js/src/builtins/loud-members.test.ts`,
  `packages/runtime-js/src/builtins/startup-options-ceiling.test.ts`

## Known Limitations

- Pass/fail lines, counts and exit codes are claimed; reporter timing, `Start at`/`Duration`, ANSI
  colors and the TTY summary window are not.
- Other vitest modes (`typecheck`, `--changed`, `--logHeapUsage`, `--ui`, workspaces/projects) are
  not claimed and untested.
- Watch shortcuts beyond `h`, Enter and `q` are not claimed; only a line typed in a terminal tab has a TTY stdin.
