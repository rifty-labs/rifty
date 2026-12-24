/**
 * Default Vite 7 template (ADR-0078/0174): install, entry, port; no Vite config, as `npm create vite`.
 * Installed `.bin/vite` owns execution; adding a template is registry data.
 */
import bakedSnapshotIdentities from '../generated/baked-snapshot-identities.json';
import { DEFAULT_VITE7_VERSION } from '../vite-project-policy.ts';
import type { ViteProjectSpec } from './project-spec.ts';

const INITIAL_MAIN_JS = `const message =
  'Hello from real Vite running inside a kernel-spawned Worker — edit me, save.';

export function render() {
  document.getElementById('app').textContent = message;
}

render();

if (import.meta.hot) {
  import.meta.hot.accept((next) => {
    next?.render();
  });
}
`;

export const VITE_TEMPLATE: ViteProjectSpec = {
  id: 'vite',
  displayName: 'Vite dev server',
  runtime: 'vite',
  // Default = Vite 7 (Rollup/esbuild); Vite 8 + Rolldown stays opt-in.
  // @rollup/wasm-node is NOT pinned here: the installer injects it as rollup's
  // same-version shadow-shim companion (ADR-0188) — a hand pin could drift.
  install: { vite: DEFAULT_VITE7_VERSION },
  // Regenerate with `pnpm snapshots:bake` after changing `install` (ADR-0135).
  bakedNodeModulesUrl: '/snapshots/vite-node-modules.json.gz',
  bakedNodeModulesSnapshotId: bakedSnapshotIdentities.snapshots.vite,
  entry: { relativePath: '/src/main.js', content: INITIAL_MAIN_JS },
  defaultPort: 5174,
  estimatedBootSeconds: 20,
  htmlTitle: 'rifty + real Vite (worker)',
};
