import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { join, parse, resolve } from 'node:path';
import type { Plugin, Rollup } from 'vite';

const HASH_LENGTH = 8;
const IMMUTABLE = 'public, max-age=31536000, immutable';
const RULE = new RegExp(`^(/\\S+)\\n  Cache-Control: ${IMMUTABLE}$`, 'gmu');

export const contentHash = (source: string | Uint8Array): string =>
  createHash('sha256').update(source).digest('base64url').slice(0, HASH_LENGTH);

/**
 * Adds to `dist/_headers` (Netlify): `immutable` for each file of `assets/` that carries its content's
 * hash in its name, by exact path. No wildcard: `assets/` may hold fixed names too, and a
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
      const hash = contentHash(source);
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
    apply: (_config, { command, isPreview }) => command === 'build' || isPreview === true,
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
    // `vite preview` answers with the rules the host will read.
    configurePreviewServer({ config, middlewares }) {
      const headers = readFileSync(resolve(config.root, config.build.outDir, '_headers'), 'utf8');
      const kept = new Set([...headers.matchAll(RULE)].map(([, path]) => path));
      middlewares.use(({ url }, response, next) => {
        if (url !== undefined && kept.has(url)) response.setHeader('Cache-Control', IMMUTABLE);
        next();
      });
    },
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
        .map((name) => `/${name}\n  Cache-Control: ${IMMUTABLE}\n`);
      await appendFile(join(dir, '_headers'), `\n${rules.join('')}`);
    },
  };
}
