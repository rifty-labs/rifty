/** The rows of `docs/public/compat/vite-command.md`. */
export const viteCommandMatrix = {
  file: 'vite-command.md',
  title: 'Compatibility matrix — installed Vite command',
  intro:
    'COI runs the installed Vite CLI without a version gate (ADR-0543). Verified: Vite 7.3.6 and 8.4.1 (the product default since 2026-12-09); 8.0.16 (the default before) is not built in the gate since 2026-12-09; its Vite-helper install and rolldown load run nightly. Every other Vite version: ⚠️ not verified; Vite 6.4.4 npm install/npx build is tested only for reaching its own CLI. No-COI builds with Vite 5, 6 (`tests/no-coi/no-coi-vite-older.spec.ts`) and 7 (`tests/no-coi/no-coi-frontend-build-set.spec.ts`), each with the esbuild its range asks for. ' +
    'Vite 8.0.16 needs the `@napi-rs/wasm-runtime@1.1.6` override that the Vite project definition adds (a hand-written manifest must declare it); other 8.x run unclaimed. ≥ 8.2 (`lightningcss ^1.33.0`) installs through the lightningcss range twin (`lightningcss.md`); 8.4.1 builds real CSS (row below). 8.4.1 `vite --version` returns `vite/8.4.1` in ≈3.1–3.7 s (3 of 3 runs; Node v24.16.0 on the same tree ≈0.2 s, native or WASI binding) and `vite build` of a one-file project builds (≈4 s, 1 run), measured 2026-12-08 with lightningcss overridden to 1.32.0: its rolldown WASI binding (1.3.4) creates its threads, passing SharedArrayBuffer `workerData` that the kernel Worker now carries shared. Until then the kernel Worker refused that `workerData` and `vite --version` did not return within ≈5 min (vite 8.2+ inferred). Without COI Vite 8 installs, and `npm install` warns that rolldown will not run on this page: its WASI binding shares memory with its threads. `vite`, `vite build` and Vitest on it exit 1 with `Not implemented: worker_threads.Worker.shared-memory` (8.4.6, `tests/no-coi/no-coi-vite-8.spec.ts`).',
  rows: [
    [
      'Installed `.bin/vite` dispatch',
      '✅',
      'No owner-registered Vite command or curated execution path; `which vite` resolves the installed binary.',
    ],
    [
      '`vite`, `vite dev`, `vite serve`, flags, help/version, unknown commands',
      '⚠️',
      "Args reach Vite's own CLI parser byte-for-byte; rifty classifies only lifecycle mode before execution. Actions are claimed at the two exact versions only.",
    ],
    [
      'Visible `vite.config.{js,mjs,ts,cjs,mts,cts}` ownership',
      '✅',
      'Ordinary user config is never hidden or overwritten. A durable seed claim preserves edits/deletion across boot, reload, and Save; explicit Reset restores the starter baseline and a new claim.',
    ],
    [
      '`vite` / `npm run dev` server lifecycle',
      '⚠️',
      "The installed CLI child publishes real listened ports; stock Vite HMR crosses the generic preview WebSocket bridge. With an API beside the page, `run().ready` names the first port proved to answer (of two opened at once usually the lower), by design: it does not wait for a page. `session.previews` lists the open ports (of several `vite preview` runs, the newest's), and the playground panel goes to the one that answers `/` with HTML.",
    ],
    [
      '`vite build` with local-importing config',
      '⚠️',
      'Vite 7.3.6 + stock esbuild-wasm Node entry reads the config graph and writes a config-defined marker into `dist/`.',
    ],
    [
      '`vite preview` and user config',
      '⚠️',
      'The real CLI loads root/`--config` normally and serves `dist/`; parity for `preview.cors`/`preview.allowedHosts` through the same-origin browser bridge remains unproven.',
    ],
    [
      '`vite optimize`',
      '⚠️',
      'Chromium runs exact Vite 7.3.6 over owner VFS; a real CJS dependency prebundle and source map are written and consumed.',
    ],
    [
      'Vite 8.4.1 build and preview',
      '⚠️',
      'Chromium runs the installed CLI, executes a real hashed Rolldown bundle, and renders it through the routed production preview iframe: 8.4.1 (the product default) through the Vite helper and as an ordinary npm project. 8.0.16 was proven the same way until 2026-12-09.',
    ],
    [
      'Vite 8 build on rolldown WASI binding ≤ 1.3.3: a thread panics when it must park',
      '⚠️',
      "Rarely a rolldown WASI thread panics `Parking not supported on this platform` (`parking_lot_core-0.9.12/src/thread_parker/wasm.rs:26`); `vite build` then exits 1 with `worker (tid = N) sent an error! unreachable`, as Node does with a thread trap (was: a hang). The guest binary's own defect: `@rolldown/binding-wasm32-wasi` ≤ 1.3.3 (Vite 8.0.16 (binding 1.0.3), 8.1–8.3 at any resolution, 8.4.0 with a lock pinning rolldown 1.3.2–1.3.3) links parking_lot_core 0.9.12, whose wasm parker panics on every park; 1.3.4 (Vite 8.4.1, or 8.4.0 freshly resolved) links only 0.10.0's pthread parker. About 1 in 15 gate runs of a 3-build spec on CI runners (2026-12-01..07); Node 24.16.0 on the same lock: this panic 0 in ~3196 CI and ~2000 local builds (its 4 CI traps were `memory access out of bounds`). Why rifty reaches a park more often is open: rifty's no-op `sched_yield` and its thread fs latency (100–400× Node's), each put into Node, gave 0 panics. Fixed at binding ≥ 1.3.4, which the product default (Vite 8.4.1) runs since 2026-12-09 (1.3.4's `'exit'` listener ends its threads, which kept the build's realm alive until ADR-0548's Correction 2026-12-09). Still exposed: a project that pins a binding ≤ 1.3.3 — one declaring Vite 8.0.16, and every Vite 8 playground project or scratch from before 2026-12-09 (it keeps 8.0.16 until Reset); no gate row builds or runs a binding ≤ 1.3.3 since 2026-12-09 (the no-COI Vite 8.0.16 row installs binding 1.0.3; without cross-origin isolation its loader fails at `worker_threads.Worker`, so no binding thread runs). Draft `backlog/playground/vite-build-rolldown-wasi-hang`",
    ],
    [
      'Saved Vite 8 projects after the default moved to 8.4.1 (2026-12-09)',
      '⚠️',
      "A Vite 8 playground project saved before 2026-12-09 still opens, edits kept, on its saved tree: Vite 8.0.16 with its runtime override and binding 1.0.3, so the park panic above; nothing tells the user that the starter moved (a saved snapshot project is matched by kind/id/template/port only, ADR-0394). A Vite 8 scratch from before 2026-12-09 (edited or not) stays on 8.0.16 and cannot be saved: Save compares it with the new starter's baseline and fails with `ProjectDefinitionMismatchError` (its message says the starter changed, the scratch and its edits stay and keep working, and Reset discards them); the edits stay in the scratch. Reset to starter… moves either to 8.4.1 and discards its edits; a copy can be kept first with the stopped project's Export (status bar) or Download workspace archive. A durable Workbench `projects.vite` project naming no Vite version, defined before 2026-12-09, does not open: `ProjectDefinitionMismatchError` says its definition changed and that resetting or deleting it discards its saved files; to keep it and 8.0.16, pass `viteVersion: '8.0.16'` plus the `/vite.config.js` earlier releases generated (only if the project brought no Vite config of its own: it was generated for no other): together they restore its earlier definition byte for byte, runtime override included. A project saved by 0.12.0 whose definition matches opens on its files, whatever its Vite version; its lock is of an older catalog (`lightningcss.md`), so `workbench.health` names the command that restores its packages, `rm -f package-lock.json && npm install` (they resolve again, so versions may change; ADR-0635). Once this release has opened the storage, 0.12.0 no longer can (`opfs.replica.mode`). A project naming no Vite that brings a lock pinning 8.0.16 installs 8.4.1 and rewrites the lock, as npm 11.17.0 does with the declared manifest.",
    ],
    [
      "Project without a Vite config (`projects.vite()`, default Vite 8.4.1; the playground's Vite 7, Vite 8 and TypeScript starters)",
      '⚠️',
      'rifty adds none: a React 19 project (CommonJS `react`/`react-dom`, no plugin) is pre-bundled and renders in Chromium, and an edit arrives over HMR without a reload. An edit of an HTML page reloads it, a nested one too (`tests/browser-unit/preview-page-address.spec.ts`). A scratch made from one of the three starters while they still carried a config cannot be saved: `ProjectDefinitionMismatchError`; its edits stay and can be exported.',
    ],
    [
      'Vite 8.4.1 esbuild isolation',
      '⚠️',
      'A cold Chromium install has no esbuild package/asset request, no installed esbuild delegate, and no published esbuild runtime before the Vite 8 entry; Rolldown owns its path.',
    ],
    [
      'Vite 8.4.1 COI build with lightningcss CSS',
      '⚠️',
      "`npm install` replays the scenario lock: npm's lock (lightningcss 1.33.0) installed once in COI, so it is rifty-traced (lightningcss-wasm 1.33.0); an npm-written lock's lightningcss pin replays in contract rows; `vite build` with `css.transformer: 'lightningcss'`, a `.module.css` and lightningcss CSS minify gives a dist byte-equal to Node 24's when the CSS-module pattern has no `[hash]`. With the default `[hash]_[local]` pattern, class names and content-hashed asset names differ from a native build: lightningcss-wasm ignores `projectRoot` (declared ceiling, `lightningcss.md`). No-COI: not run (Vite 8's rolldown WASI binding fails at load).",
    ],
    [
      "Vite at project root `/` (`publicProjectRoot: '/'`)",
      '⚠️',
      "Installed Vite runs its upstream bytes at every root, so a `/`-rooted project takes upstream's own code paths, as real Node 24 + Vite 7.3.6 at `/`: every resolved id is served as `/@id//<path>` (the React Refresh preamble `/@react-refresh` and the component's `/@id//@react-refresh` are two module instances). With watching enabled, Vite restarts on `vite.config.js` without edits. In the tested layout, an ignored `sbin → src` symlink also causes root-file changes to be reported. `vite build`/`preview` work. Not repaired by rifty (ADR-0533); the default root `/home/project` has neither edge. Vite 8 at `/`: byte identity only.",
    ],
    [
      'Server-capable non-Vite `.bin` commands',
      '✅',
      'The same generic child/port/preview lifecycle is browser-proven with a non-Vite server.',
    ],
  ],
  tests: [
    '`tests/browser-unit/vite6-upstream-cli.spec.ts`',
    '`tests/browser-unit/vite-without-config.spec.ts`',
    '`tests/e2e/vite-starter-stock.spec.ts`',
    '`tests/integration/vite-cli-prep.test.ts`',
    '`apps/playground/src/glue/vite-config-seed.test.ts`',
    '`apps/playground/src/glue/vite-config-seed.fault.test.ts`',
    '`tests/browser-unit/owner-publish-and-persistence.spec.ts`',
    '`tests/browser-unit/esbuild-vite-contract.spec.ts`',
    '`tests/browser-unit/vite-at-root.spec.ts`',
    '`tests/browser-unit/vite-css-build.spec.ts`',
    '`tests/e2e/vite-command-honesty.spec.ts`',
    '`tests/e2e/vite7-build-preview.spec.ts`',
    '`tests/e2e/m7-preview-sw.spec.ts`',
    '`tests/e2e/generic-dev-server-lifecycle.spec.ts`',
  ],
  limitations: [
    'The Vite 7.3.6 fixture keeps esbuild 0.28.0 to preserve ADR-0375 exact COI/no-COI build bytes; fresh installs resolve the requested range. Vite 8.4.1 dev/build/preview uses Rolldown with an empty esbuild plan.',
    'Vite 8 `vite optimize`, other Vite 8 versions, and broader config/plugin parity are not claimed by the Vite 8 build/preview smoke.',
    'Preview traffic traverses the same-origin Service Worker/owner bridge, so `preview.cors` and `preview.allowedHosts` need direct-Node differential proof.',
    'Fallback-port publication when the requested Vite port is busy still needs browser proof; no hidden `strictPort` force exists.',
  ],
};
