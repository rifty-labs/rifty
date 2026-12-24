import bakedSnapshotIdentities from '../generated/baked-snapshot-identities.json';
/**
 * Vite 8 opt-in template: no Vite config, as `npm create vite`.
 */
import { DEFAULT_VITE8_VERSION } from '../vite-project-policy.ts';
import type { ViteProjectSpec } from './project-spec.ts';

const INITIAL_MAIN_JS = `const message =
  'Hello from real Vite 8 (Rolldown) running inside a kernel-spawned Worker — edit me, save.';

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

export const VITE8_TEMPLATE: ViteProjectSpec = {
  id: 'vite8',
  displayName: 'Vite 8 (Rolldown experimental)',
  runtime: 'vite',
  install: { vite: DEFAULT_VITE8_VERSION },
  bakedNodeModulesUrl: '/snapshots/vite8-node-modules.json.gz',
  bakedNodeModulesSnapshotId: bakedSnapshotIdentities.snapshots.vite8,
  entry: { relativePath: '/src/main.js', content: INITIAL_MAIN_JS },
  defaultPort: 5174,
  estimatedBootSeconds: 25,
  htmlTitle: 'rifty + real Vite 8 (Rolldown, worker)',
};
