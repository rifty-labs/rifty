import { createHash } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { join, parse } from 'node:path';
import type { Plugin, Rollup } from 'vite';

const HASH_LENGTH = 8;

/**
 * Adds to `dist/_headers` (Netlify): `immutable` for each file of `assets/` that carries its content's
 * hash in its name, by exact path. No wildcard: `assets/` holds fixed names too (`zlib.wasm`), and a
 * name of an older deploy answers `index.html`, which a browser would then keep for a year.
 */
export function immutableAssetsPlugin(
  /** Hashed files emitted under a `fileName`: Rollup knows only those it named itself. */
  hashed: Set<string>,
): Plugin {
  const given = new Set<string>();
  // Rollup does not tell which assets it named by hash: it gets the hash from here.
  const nameAssets: Plugin['outputOptions'] = (options) => ({
    ...options,
    assetFileNames({ source }) {
      const hash = createHash('sha256').update(source).digest('base64url').slice(0, HASH_LENGTH);
      given.add(hash);
      return `assets/[name]-${hash}[extname]`;
    },
  });
  const namedByContent = (file: Rollup.OutputAsset | Rollup.OutputChunk): boolean =>
    file.type === 'chunk'
      ? // The preliminary name holds a placeholder where the hash goes.
        file.preliminaryFileName !== file.fileName
      : given.has(parse(file.fileName).name.slice(-HASH_LENGTH));
  return {
    name: 'rifty:immutable-assets',
    apply: 'build',
    // Vite's own `new Worker(new URL(…))` files: named by a build of their own.
    config: () => ({
      worker: {
        plugins: () => [
          {
            name: 'rifty:immutable-worker-assets',
            outputOptions: nameAssets,
            // Its chunks are assets of the page's build.
            generateBundle(_options, bundle) {
              for (const file of Object.values(bundle))
                if (file.type === 'chunk' && namedByContent(file)) hashed.add(file.fileName);
            },
          },
        ],
      },
    }),
    outputOptions: nameAssets,
    // Vite has copied `public/_headers` by now.
    async writeBundle({ dir }, bundle) {
      if (dir === undefined) throw new Error('rifty:immutable-assets: no output directory');
      const files = Object.values(bundle)
        .filter((file) => namedByContent(file) || hashed.has(file.fileName))
        .map(({ fileName }) => fileName)
        .filter((name) => name.startsWith('assets/'));
      if (files.length === 0) return;
      const rules = files
        .sort()
        .map((name) => `/${name}\n  Cache-Control: public, max-age=31536000, immutable\n`);
      await appendFile(join(dir, '_headers'), `\n${rules.join('')}`);
    },
  };
}
