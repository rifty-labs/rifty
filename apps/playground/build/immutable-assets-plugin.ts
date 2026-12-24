import { appendFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { Plugin, Rollup } from 'vite';

/**
 * Whether Rollup's `[name]-[hash]` named the file. The bundle does not tell: an asset emitted with a
 * `name` and a fixed `fileName` lists both, and a configured pattern may have no hash.
 */
function namedByHash(file: Rollup.OutputAsset | Rollup.OutputChunk): boolean {
  const { name } = posix.parse(file.fileName);
  const stems =
    file.type === 'chunk' ? [file.name] : file.names.map((given) => posix.parse(given).name);
  return stems.some(
    (stem) => name.startsWith(`${stem}-`) && /^[\w-]{8}$/u.test(name.slice(stem.length + 1)),
  );
}

/**
 * Adds to `dist/_headers` (Netlify): `immutable` for each file of `assets/` that carries its content's
 * hash in its name, by exact path. No wildcard: `assets/` holds fixed names too (`zlib.wasm`), and a
 * name of an older deploy answers `index.html`, which a browser would then keep for a year.
 */
export function immutableAssetsPlugin(
  /** Hashed files emitted under a `fileName`: Rollup knows only those it named itself. */
  hashed: Set<string>,
): Plugin {
  let assets = '';
  return {
    name: 'rifty:immutable-assets',
    apply: 'build',
    // Vite's own `new Worker(new URL(…))` files: named by a build of their own.
    config: () => ({
      worker: {
        plugins: () => [
          {
            name: 'rifty:immutable-worker-assets',
            generateBundle(_options, bundle) {
              for (const file of Object.values(bundle))
                if (file.type === 'chunk' && namedByHash(file)) hashed.add(file.fileName);
            },
          },
        ],
      },
    }),
    configResolved(config) {
      assets = `${config.build.assetsDir}/`;
    },
    // Vite has copied `public/_headers` by now.
    async writeBundle({ dir }, bundle) {
      if (dir === undefined) throw new Error('rifty:immutable-assets: no output directory');
      const files = Object.values(bundle)
        .filter((file) => namedByHash(file) || hashed.has(file.fileName))
        .map(({ fileName }) => fileName)
        .filter((name) => name.startsWith(assets));
      if (files.length === 0) return;
      const rules = files
        .sort()
        .map((name) => `/${name}\n  Cache-Control: public, max-age=31536000, immutable\n`);
      await appendFile(join(dir, '_headers'), `\n${rules.join('')}`);
    },
  };
}
