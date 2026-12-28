import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { type Plugin, createLogger, defineConfig } from 'vite';
import { buildSupportAssets, supportAssets } from '../../tools/publishing/build-support-assets.mjs';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { riftyRegistry } from '../../tools/registry/src/vite-plugin.ts';
import { recordDepOptimize } from './build/dep-optimize-log.ts';
import { publishedDevWorkersPlugin } from './build/published-dev-workers-plugin.ts';
import { rifySwPlugin } from './build/sw-plugin.ts';
import { typescriptCjsNames } from './build/typescript-cjs-names.ts';

const port = Number(process.env.RIFTY_NO_COI_PORT ?? 5411);

/** External-network fault boundary: admit the request, then stay silent. */
function stalledRegistryPlugin(): Plugin {
  return {
    name: 'rifty:no-coi-stalled-registry',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__no-coi-stall-registry', (_request, response) => {
        response.on('close', () => response.end());
      });
    },
  };
}

/** The npm image on a slow line: steady progress, 35 s in all, past a Service Worker call's 30 s. */
function slowNpmImagePlugin(): Plugin {
  return {
    name: 'rifty:no-coi-slow-npm-image',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__no-coi-slow-npm-image', async (_request, response) => {
        const image: Buffer = buildNpmImage();
        const step = Math.ceil(image.length / 8);
        response.setHeader('Content-Length', image.length);
        for (let at = 0; at < image.length && !response.destroyed; at += step) {
          if (at > 0) await new Promise((resolve) => setTimeout(resolve, 5_000));
          response.write(image.subarray(at, at + step));
        }
        response.end();
      });
    },
  };
}

/** Same emitted prerequisite probes as the published SDK; no product substitution. */
function browserSupportProbes(): Plugin {
  return {
    name: 'rifty:browser-support-probes',
    async configureServer(server) {
      const directory = resolve('node_modules/.browser-support-probes');
      await buildSupportAssets(directory);
      server.middlewares.use('/browser-support-probes', (request, response, next) => {
        const name = request.url?.split('?')[0]?.slice(1);
        if (!supportAssets.some((entry: string) => `${entry}.js` === name)) return next();
        readFile(resolve(directory, name!)).then((bytes) => {
          response.setHeader('Content-Type', 'text/javascript');
          response.end(bytes);
        }, next);
      });
    },
  };
}

/** Dedicated headerless host. Never import the Playground COI config. */
export default defineConfig({
  cacheDir: `node_modules/.vite-no-coi-${port}`,
  customLogger: recordDepOptimize(createLogger()),
  plugins: [
    typescriptCjsNames(),
    // playwright.no-coi.config.ts sets it.
    ...(process.env.RIFTY_PUBLISHED_WORKERS === '1' ? [publishedDevWorkersPlugin()] : []),
    // The frontend-build set's service worker: no preview routing (map item 6).
    rifySwPlugin({
      served: {
        '/no-coi-frontend-build-sw.js': 'tests/no-coi/fixtures/no-coi-frontend-build-sw.ts',
      },
    }),
    stalledRegistryPlugin(),
    slowNpmImagePlugin(),
    browserSupportProbes(),
    riftyRegistry(),
  ],
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
  },
  worker: { format: 'es' },
  resolve: {
    alias: {
      os: '@riftydev/runtime-js/builtins/os',
      path: '@riftydev/runtime-js/builtins/path',
      perf_hooks: '@riftydev/runtime-js/builtins/perf_hooks',
      fs: '@riftydev/runtime-js/builtins/fs',
    },
  },
  optimizeDeps: {
    // Pre-bundle at the shipped ES2022 floor (ADR-0469), not Vite's es2020 default: esbuild's
    // class-field lowering moves `super()` into Node's `NodeError` `get ["constructor"]()`
    // (generated node:events, ADR-0580) — a SyntaxError in every pre-bundled graph reaching io.
    // No source maps: 45 of the 69 MB this cache takes per port in every worktree.
    esbuildOptions: { target: 'es2022', sourcemap: false },
    // A measured host must never reload because Vite discovers a late Worker
    // dependency. Explicit includes below are the only prebundled graph.
    noDiscovery: true,
    include: [
      '@riftydev/agent > @earendil-works/pi-agent-core',
      '@riftydev/agent > @earendil-works/pi-ai',
      '@riftydev/agent > @earendil-works/pi-ai/api/openai-completions',
      '@riftydev/agent > typebox',
      '@riftydev/agent > typebox/format',
      '@riftydev/runtime-js > @jitl/quickjs-wasmfile-release-sync/emscripten-module',
      '@riftydev/runtime-js > @jitl/quickjs-wasmfile-release-sync/ffi',
      '@riftydev/runtime-js > acorn',
      '@riftydev/runtime-js > quickjs-emscripten-core',
      '@riftydev/runtime-js > semver/functions/satisfies.js',
      '@riftydev/git > isomorphic-git',
      '@riftydev/npm-client > semver/functions/compare.js',
      '@riftydev/npm-client > semver/functions/parse.js',
      '@riftydev/npm-client > semver/functions/satisfies.js',
      '@riftydev/npm-client > semver/ranges/valid.js',
      '@riftydev/workbench > semver/functions/valid.js',
      '@riftydev/workbench > semver/ranges/valid.js',
      '@riftydev/workbench > semver/ranges/subset.js',
      '@riftydev/workbench > semver/ranges/intersects.js',
      'sql.js',
      'typescript',
    ],
  },
});
