import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Plugin } from 'vite';

/**
 * Adds to `dist/_headers` (Netlify): `immutable` for each file of `assets/` that carries its content's
 * hash in its name, by exact path. No wildcard: `assets/` holds fixed names too (`zlib.wasm`), and a
 * name of an older deploy answers `index.html`, which a browser would then keep for a year.
 */
export function immutableAssetsPlugin(
  /** Hashed files other plugins emit under a `fileName`; Rollup knows only those it named itself. */
  hashed: ReadonlySet<string>,
): Plugin {
  let assets = '';
  return {
    name: 'rifty:immutable-assets',
    apply: 'build',
    configResolved(config) {
      assets = `${config.build.assetsDir}/`;
    },
    // Vite has copied `public/_headers` by now.
    async writeBundle({ dir }, bundle) {
      if (dir === undefined) throw new Error('rifty:immutable-assets: no output directory');
      const files = Object.values(bundle)
        .filter((file) => file.type === 'chunk' || file.names.length > 0 || hashed.has(file.fileName))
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
