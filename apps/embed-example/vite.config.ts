import { defineConfig } from 'vite';

const target = process.env.RIFTY_REGISTRY_TARGET;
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
  publicDir: 'build/public',
  server: host,
  preview: host,
  build: { target: 'es2022' },
  optimizeDeps: { esbuildOptions: { target: 'es2022' } },
});
