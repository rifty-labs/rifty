import { readFile } from 'node:fs/promises';
const here = new URL('.', import.meta.url);
function buildLightningcssMatrix(verified) {
  return {
    file: 'lightningcss.md',
    title: 'Compatibility matrix — lightningcss',
    intro: `Rifty installs unmodified upstream lightningcss-wasm for the lightningcss version the project asks for or its lock pins, with COI and without (recipe \`rifty.shadow-substitution.lightningcss.wasm.v1\`, ADR-0543). Verified against native lightningcss on Node 24: ${verified.join(', ')}. Other versions in \`^1.23.0\` (the range rifty admits): ⚠️ not verified. It is lightningcss-wasm, not the native binding: its own differences from native stay visible below.`,
    rows: [
      [
        'Range admission and replay',
        '✅',
        "The requested range resolves to the newest lightningcss-wasm in range (Vite 8.4.1's `^1.33.0` → 1.33.0; `^1.30.0` → 1.33.0). An npm-written lock replays its own lightningcss pin, as `npm ci` does (ADR-0361); a pin whose lightningcss-wasm version is not published fails by name.",
      ],
      [
        'transform / bundleAsync (CSS modules) parity',
        '✅',
        "`transform` (minify, targets; CSS modules with a relative filename) and `bundleAsync` with CSS modules run in rifty with COI equal to native lightningcss on Node 24 for every verified version (`exports` compared as a map: native key order is a Rust HashMap's); without COI 1.33.0 (`tests/no-coi/no-coi-vite-8.spec.ts`), and so does a Vite 7.3.8 build with it (`no-coi-vite-older.spec.ts`). Vite 8.4.1 with COI: `vite build` with `css.transformer: 'lightningcss'`, `.module.css` and lightningcss CSS minify gives a dist byte-equal to Node's when the CSS-module pattern has no `[hash]`.",
      ],
      [
        'Overlapping bundleAsync calls',
        '⚠️',
        'The installer and the load-time twin isolate overlapping calls. Verified on 1.33.0 against native Node 24, including nested and failed resolvers. Each call uses a private WASM instance. Returned CSS and source maps are copied out of linear memory. Keeping a parse error with an unread stack can retain its instance on V8. Remove the shim when upstream isolates Asyncify state (#824).',
      ],
      [
        'CSS-module class names with `projectRoot` (Vite lightningcss transformer)',
        '⚠️',
        "Declared ceiling, both tiers: upstream lightningcss-wasm ignores `projectRoot` and hashes the absolute filename (reproduced on Node 24 without rifty, 1.32.0 and 1.33.0). A Vite build with `css.transformer: 'lightningcss'` and the default `[hash]_[local]` pattern gets class names, and therefore content-hashed asset names, different from a native-Node build of the same project. JS and CSS agree on every name, so the app behaves the same. Names are stable for one project root and change with it: rifty's root is `/home/project`; an embedder can set another with the Workbench option `publicProjectRoot` (ADR-0531). Kill: upstream wasm honours `projectRoot` (`docs/backlog/npm-client/lightningcss-wasm-project-root-hash.md`).",
      ],
      [
        'Twins outside `^1.23.0`',
        '❌',
        "Refused by name before the tree is written: `NotImplementedError('shadow-registry.lightningcss@<version>')`, unless an earlier check names its own feature (1.21.6 and older: `lightningcss.acquisition`, `napi-wasm` not bundled). Older twins are not proven; 1.21.7's node entry lacks `bundle`, `bundleAsync` and `composeVisitors`, which the facade re-exports. Exit: `npm install lightningcss` re-resolves the declared range; a range that does not reach 1.23.0 must be widened first, e.g. `npm install lightningcss@^1.33.0`. A newer 1.x twin whose tarball `package.json` gives the facade no node entry is refused with `NotImplementedError('lightningcss.node-entry')`; an ESM node entry is loaded as Node 24 does it (`require(esm)`).",
      ],
      [
        'CJS / ESM facade',
        '⚠️',
        'In rifty, CJS and ESM share the guarded `bundleAsync`. ESM re-exports `Features`, `browserslistToTargets`, `bundle`, `bundleAsync`, `composeVisitors`, `transform`, and `transformStyleAttribute`; its default is the facade API. A real Node 24 probe transforms CSS through both facade entries without calling init: the twin selects synchronously initialized `wasm-node.cjs` / `wasm-node.mjs`.',
      ],
      [
        'Default browser entry initialization',
        '⚠️',
        'The upstream browser entry `index.mjs`, probed directly on Node, throws `TypeError` on `transform` before async `init()`; after initialization with the real WASM bytes it transforms CSS. The loader runs the upstream Node entry with a shared compiled WASM module and private bindings for each `bundleAsync` call.',
      ],
      [
        'Locks traced by an older catalog',
        '⚠️',
        'A rifty-traced package-lock.json written before this catalog (any lightningcss recipe change invalidates it, ADR-0543: no migration) fails once with EBROKENLOCK. The message says nothing was installed and names the exit that works: delete package-lock.json and install again; installed versions may change.',
      ],
      [
        'Acquisition dependency projection drift',
        '❌',
        "Throws `NotImplementedError('lightningcss.acquisition')` when the acquired twin's dependency projection differs from the recipe; the archive retains bundled `napi-wasm`.",
      ],
      [
        'CLI / bin',
        '❌',
        'No CLI or bin is published by this facade; no invented lightningcss CLI throw is claimed.',
      ],
      [
        'TypeScript declarations',
        '❌',
        'The facade publishes no types entry or declaration files. The twin has declarations, but the lightningcss facade does not expose them; this is missing metadata, not a runtime throw.',
      ],
    ],
    tests: [
      '`tools/checks/lightningcss-compat-matrix.test.ts`',
      '`packages/npm-client/src/installer-shadow-shims.test.ts`',
      '`packages/npm-client/src/internal/shadow/admission.contract.test.ts`',
      '`packages/npm-client/src/installer-shadow-recipe-v2-acquisition-replay-authority.contract.test.ts`',
      '`packages/npm-client/src/installer-npm-lock-trigger-pin.contract.test.ts`',
      '`packages/npm-client/src/internal/shadow/node-entry.contract.test.ts`',
      '`packages/workbench/src/glue/npm-shell-lightningcss-lock-exit.contract.test.ts`',
      '`tests/browser-unit/lightningcss-twin-parity.spec.ts`',
      '`tests/browser-unit/lightningcss-overlap.spec.ts`',
      '`tests/no-coi/no-coi-vite-8.spec.ts`',
      '`tests/integration/twin-substitution-parity.test.ts`',
      '`tests/browser-unit/vite-css-build.spec.ts`',
    ],
    limitations: [
      'lightningcss-wasm on Node 24 is the twin; native lightningcss is the parity oracle. Native-binding behaviour the wasm build lacks stays a visible difference, not a rifty patch.',
    ],
  };
}
const lightningcssVerified = JSON.parse(
  await readFile(new URL('../shadow-registry/lightningcss-verified.json', here), 'utf8'),
);
export const lightningcssMatrix = buildLightningcssMatrix(lightningcssVerified);
