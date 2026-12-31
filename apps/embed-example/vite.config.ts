import { defineConfig } from 'vite';

const target = process.env.RIFTY_REGISTRY_TARGET;
const mirror = target ? new URL(target) : undefined;
const host = {
  headers: {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'credentialless',
  },
  proxy: target
    ? {
        '/npm-registry': {
          target,
          changeOrigin: true,
          rewrite: (path: string) => path.replace(/^\/npm-registry/u, ''),
        },
      }
    : undefined,
};

export default defineConfig({
  // A mirror names its archives by its own address: the page asks them through the proxy too, unless
  // the registry is under a path, which `registryOrigin` cannot name.
  define: {
    'import.meta.env.RIFTY_REGISTRY_ORIGIN': JSON.stringify(
      mirror?.pathname === '/' ? mirror.origin : '',
    ),
  },
  publicDir: 'build/public',
  server: host,
  preview: host,
  build: { target: 'es2022' },
  optimizeDeps: { esbuildOptions: { target: 'es2022' } },
});
