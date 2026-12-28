import type { WorkbenchOptions } from '@riftydev/workbench';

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
  },
  storage: { persistence: 'required', namespace: 'embed-example' },
};
