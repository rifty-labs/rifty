import { defineConfig } from 'vite';

/** As the frontend-build consumer's: the page, the Worker and the service worker at fixed URLs. */
export default defineConfig({
  build: {
    target: 'esnext',
    // No preload dependencies: with them Vite's helper reads `document`, absent in the Worker.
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
