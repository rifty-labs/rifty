---
area: runtime-js
status: draft
title: "`child_process.spawn('npm' | 'npx')` and `sh -c 'npm …'` run npm as the terminal does instead of ENOENT"
created: 2026-09-27
why: guest code that spawns `npm`, `npx` or an installed bin gets `spawn npm ENOENT` (exit 127) although the rifty shell can run exactly those commands; only native binaries are a browser ceiling
sources: [docs/backlog/distribution/reference/no-coi-agent-host-kit-evidence.md]
code: [packages/runtime-js/src/builtins/child_process.ts, packages/runtime-js/src/builtins/child_process-ceiling.test.ts]
---

## Context

PR #729 delivered the bin half: a command is found on the env's `PATH` as
`execvp` finds it and run by its `#!` line (`node_modules/.bin/*` on `PATH`,
`sh -c` / `exec` / `shell: true` through the rifty shell, `process.execPath`);
parity `child_process/script-runner-path-bin`, `child_process/command-identity`.
Left: `npm`/`npx` — the terminal's builtins, on no `PATH`: `spawn('npm')` is
ENOENT, `sh -c 'npm …'` 127 (compat process.md «sh -c» row). Decided with the
user's shadow-registry and npm/pnpm plans.

`next@16.5.3` stops here (2026-12-24, Workbench terminal, built-in npm). Project: `next.config.js`, `app/page.js`,
`app/layout.js`; `npm i next@16.5.3 react react-dom`, then `npx next build`, with `--webpack` or without:
`Failed to get registry from "npm".`, then `Failed to load SWC binary for rifty/wasm32`, exit 1.

- No `@next/swc-<os>-<cpu>` of its `optionalDependencies` fits `rifty/wasm32` (npm 11.21.3 skips them too), so Next
  downloads `@next/swc-wasm-nodejs` itself. For the address `dist/lib/helpers/get-registry.js` runs
  `execFile('npm', ['config', 'get', 'registry', '--no-workspaces'])` and expects a line that starts with `http`;
  any failure of the command is fatal to the download.
- npm 11.21.3 (host; the Workbench with `npmImageUrl`): the registry's address, exit 0, and Next goes on to the build.
  Built-in npm: `spawn npm ENOENT`. Found on `PATH` it would still fail: the terminal's
  `npm config get registry` is `npm: unknown subcommand 'config'`, exit 1.
- `@next/swc-wasm-nodejs@16.5.3` installed beside `next` changes nothing: Next looks in `next/wasm/`.

Measured 2026-12-23, `npm config get registry` from a guest file, Chromium COI Workbench, built-in npm
(Node 24.16.0 + npm 11.21.3: exit 0, the registry URL, for all five):

| Call | Result |
|---|---|
| `exec(line)`, `spawn(…, { shell: true })` | 127, `npm: command not found` |
| `execFile('npm', …)` | `ENOENT` |
| `spawnSync('npm', …)` | `error` ENOENT, `status` null |
| `execSync(line)` | throws `EUNSUPPORTED`: only `node <script>` |

Who asks npm for its config (read in the published packages, not run): asynchronously create-astro, astro,
storybook, np, npm-check-updates, Vue CLI (its npm-compatible bin); synchronously Next (`execSync`,
`next dev` 15 without a native swc), nx, create-next-app, create-expo, create-react-app
(`execSync`; `spawn.sync` for `config list`). Keys: `registry`, `<scope>:registry`, `https-proxy`,
`save-exact`, `tag-version-prefix`, `preid`, `min-release-age`, `prefix`; flags `--no-workspaces`,
`--workspaces=false`, `--include-workspace-root`.

Branch `t3/npm-config-get` (no PR) holds `npm config get` for the built-in npm, those keys but `prefix`,
with 16 rows equal to npm 11.21.3 (`tests/integration/npm-config-get.parity.test.ts`). Typed only, so no
tool reaches it until this item is done.

Earlier context (2026-09-27):

Finding (fidelity audit row 11). `child_process.ts:323-325,461-466` maps
every non-`node` command to `spawn <cmd> ENOENT`; `child_process-ceiling.
test.ts` pins it as a ceiling. For `git`, `sh`, native binaries that is
honest. For `npm`, `npx` and `node_modules/.bin/*` scripts the rifty shell
already resolves and runs them (`packages/shell`), so the ENOENT is an
invented gap: Node programs and test runners that `spawn('npm', ['run', …])`
or `execSync('vite build')` fail where Node succeeds. Oracle: real Node 24
resolving the same commands via PATH. Outside the no-COI agent host kit.

## Out of scope

- Native binaries, `sh -c` with shell syntax beyond the rifty shell's grammar (loud).

## Question

- 2026-10-20 — file-stdout sweep also hit `spawn(process.execPath, ['child.cjs'])`:
  Node 24.16.0 wrote `payload`; Chromium produced an empty file. Initial probe
  omitted the child's exit assertion, so its exact refusal remains unproven.
  `process.execPath` is `/usr/local/bin/rifty`; the Worker selector accepts only
  `node`. Reproduce with a materialized child writing `payload`, capture
  error/close/output before selecting a repair. `spawn('node', …)` passes the
  actual inherited-fd carrier (`tests/browser-unit/file-stdout.spec.ts`).
  Owner: runtime-js; trigger: this item's pickup. Same command-selection
  boundary; outside esbuild-upstream-twin's observed stock entry paths.
