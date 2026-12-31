import type { WorkbenchOptions } from '@riftydev/workbench';

/** `RIFTY_REGISTRY_TARGET` when Vite started or built, if it is an origin (vite.config.ts). */
declare const __RIFTY_REGISTRY_ORIGIN__: string | null;

export const options: WorkbenchOptions = {
  deployment: {
    workers: {
      owner: '/rifty/owner-worker.js',
      kernel: '/rifty/kernel-worker.js',
      node: '/rifty/node-worker.js',
      devServer: '/rifty/dev-server-worker.js',
    },
    serviceWorker: { url: '/sw.js', scope: '/' },
    previewProbeTimeoutMs: 30_000,
  },
  packageAcquisition: {
    installOnRun: true,
    registryUrl: new URL('/npm-registry/', location.origin).href,
    ...(__RIFTY_REGISTRY_ORIGIN__ && { registryOrigin: __RIFTY_REGISTRY_ORIGIN__ }),
  },
  storage: { persistence: 'required', namespace: 'embed-example' },
};
