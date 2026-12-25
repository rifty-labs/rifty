import type { Plugin } from 'vite';

/**
 * The `typescript` UMD reads CommonJS's `__filename`/`__dirname` at eval, for diagnostic path strings
 * only. In dev they go into the pre-bundle: a top-level `define` would be a global of every Worker
 * (`/@vite/env`), where a guest's ES module takes `typeof __dirname` for CommonJS (synckit).
 */
const NAMES = { __filename: '"/typescript.js"', __dirname: '"/"' };

export function typescriptCjsNames(): Plugin {
  return {
    name: 'rifty:typescript-cjs-names',
    config: (_config, { command, mode }) =>
      command === 'build'
        ? { define: NAMES }
        : {
            optimizeDeps: {
              esbuildOptions: {
                // Vite's own, which this object replaces.
                define: {
                  'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || mode),
                  ...NAMES,
                },
              },
            },
          },
  };
}
