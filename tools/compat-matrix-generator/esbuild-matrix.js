import { readFile } from 'node:fs/promises';
const here = new URL('.', import.meta.url);
function buildEsbuildMatrix(verified) {
  return {
    file: 'esbuild-js-api.md',
    title: 'Compatibility matrix — esbuild JavaScript API',
    intro: `COI installs unmodified upstream esbuild-wasm for the requested esbuild range (ADR-0543). Verified against stock esbuild-wasm on Node 24: ${verified.join(', ')}. Other admitted versions: ⚠️ not verified. No generated client or esbuild patches load. No-COI installs the requested version too, and runs its Node client through SW-backed children (ADR-0539); an active rifty SW is required.`,
    rows: [
      [
        'TypeScript declarations',
        '✅',
        'Both tiers resolve types to unchanged esbuild-wasm lib/main.d.ts; 0.28.0 bytes match native esbuild. Node10, Node16 and Bundler resolution plus the VFS language service are proven for the verified versions with COI and for 0.28.0 without; the file is the same.',
      ],
      [
        'Upstream source / range admission',
        '✅',
        'COI and no-COI. Complete upstream tarball bytes retained; one thin name/types/bin facade, selected version unchanged. Other resolved versions are admitted without a verified-version allowlist. An npm-written lock replays its own esbuild pin, as `npm ci` does (ADR-0361); a pin whose esbuild-wasm version is not published fails by name.',
      ],
      [
        'COI async API and lifecycle',
        '✅',
        'Live Node differential: transform/diagnostics, build/metadata, plugins, contexts/rebuild/cancel/watch/dispose, initialize/stop/restart; CLI pipe, TTY and file output. The file-output quirk follows stock Node, not native esbuild.',
      ],
      [
        'COI context.serve',
        '⚠️',
        'Same upstream WebAssembly limitation/error as esbuild-wasm on Node; no independent native-esbuild serve claim.',
      ],
      [
        'COI Sync family',
        '⚠️',
        'Both upstream routes answer as on Node, browser-proven for the verified versions only: a `worker_threads` Worker (the default) and, with `ESBUILD_WORKER_THREADS=0`, `execFileSync`. buildSync, transformSync, formatMessagesSync, analyzeMetafileSync.',
      ],
      [
        'No-COI upstream Node client',
        '⚠️',
        "Transform and build are browser-proven at 0.21.5 (Vite 5), 0.25.12 (Vite 6) and 0.28.0: `vite build` writes what it writes in Node. Other versions install and are not verified. The command (`npx esbuild`, an npm script, `.bin/esbuild`) is `esbuild-wasm`'s own and gives Node's output (`no-coi-esbuild-cli.spec.ts`, 0.28.2). ❌ `--serve`: esbuild itself refuses it in WebAssembly. ⚠️ With no arguments it waits for input; in a terminal native esbuild prints its help. ❌ What waits for a Worker or a process: next row.",
      ],
      [
        'No-COI Sync family',
        '⚠️',
        'Run in place of the process upstream starts for them, with its answers (ADR-0539; `esbuild-in-place.test.ts` at 0.21.5, 0.25.12, 0.28.0 and 0.28.2: errors, minify, source maps, over 1 MB): `transformSync`, `formatMessagesSync`, `analyzeMetafileSync`. `ESBUILD_WORKER_THREADS=1` asks for the upstream Worker: `worker_threads.Worker` refuses. No such route, each refused by name: the package `esbuild-wasm` required by its own name (`worker_threads.Worker`, after `esbuild` `child_process.execFileSync`), an `esbuild` first required after it (`worker_threads.Worker`), `build.esbuild` of a plugin (`child_process.execFileSync`; the `esbuild` the program requires answers there). The text of a refused call (a wrong option, an error thrown by an option) is the one of `ESBUILD_WORKER_THREADS=0`. All of it is of an `esbuild` the built-in npm installed; one that npm of `npmImageUrl` installed (observed at 0.28.2) refuses every synchronous call as `worker_threads.Worker`, tsx with it. esbuild 0.14.27 and older: refused by name (`its run gives no answer`; to 0.11 `worker_threads.Worker`). ❌ `buildSync` (`child_process.execFileSync`).',
      ],
    ],
    tests: [
      '`tests/integration/esbuild-declarations.test.ts`',
      '`packages/npm-client/src/installer-npm-lock-trigger-pin.contract.test.ts`',
      '`tests/browser-unit/esbuild-upstream-twin.spec.ts`',
      '`tests/browser-unit/esbuild-upstream-host.spec.ts`',
      '`tests/browser-unit/esbuild-vite-contract.spec.ts`',
      '`tests/no-coi/no-coi-esbuild-retirement.spec.ts`',
      '`tests/no-coi/no-coi-import-tools.spec.ts`',
      '`tests/no-coi/no-coi-vite-older.spec.ts`',
      '`tools/shadow-registry/src/internal/esbuild-in-place.test.ts`',
      '`tests/no-coi/no-coi-sandbox-build-loop.spec.ts`',
      '`tests/integration/no-coi-esbuild-graph-proof.mjs`',
    ],
    limitations: [
      'COI: esbuild-wasm on Node 24 is the oracle; native-esbuild differences remain visible. A verified version adds only its list entry and upstream archive; the same differential runs in browser-unit CI.',
      'No-COI: requires an active rifty SW. The COI differential matrix is not a no-COI API claim.',
    ],
  };
}

const esbuildVerified = JSON.parse(
  await readFile(new URL('../shadow-registry/esbuild-upstream-verified.json', here), 'utf8'),
);
export const esbuildMatrix = buildEsbuildMatrix(esbuildVerified);
