import { defineConfig } from 'vite';

/**
 * The host's own build: the page, and the Worker and service worker at the fixed URLs the page
 * hands `createNoCoiSandbox`. No COOP/COEP on `vite preview`.
 */
export default defineConfig({
  build: {
    target: 'esnext',
    // Vite's preload helper reads `document`; the Worker's `import()`s must stay plain.
    modulePreload: false,
    rollupOptions: {
      input: { page: 'index.html', worker: 'src/worker.ts', sw: 'src/sw.ts' },
      output: {
        entryFileNames: ({ name }) =>
          name === 'worker' || name === 'sw' ? '[name].js' : 'assets/[name]-[hash].js',
      },
    },
  },
});
