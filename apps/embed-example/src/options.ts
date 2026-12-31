import type { WorkbenchOptions } from '@riftydev/workbench';

/** `RIFTY_REGISTRY_TARGET` when Vite started or built, if it is an origin (vite.config.ts). */
const registryOrigin: string | undefined = import.meta.env.RIFTY_REGISTRY_ORIGIN;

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
    ...(registryOrigin && { registryOrigin }),
  },
  storage: { persistence: 'required', namespace: 'embed-example' },
};
