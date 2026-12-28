import type { ParityCase } from '../../src/types.ts';

/**
 * `import.meta.resolve(spec)` (Node v20.6, sync) — real resolution via the
 * loader's resolver, replacing the inline `new URL(s, baseUrl).href` stub that
 * returned a WRONG `file://` URL for bare specifiers (it resolved `'lodashy'` to
 * `file://<cwd>/lodashy` instead of walking node_modules). `node:` builtins keep
 * their `node:` id. file:// URLs are normalised to suffix booleans so the case
 * is stable across Node's tmpdir cwd and rifty's `/work` cwd.
 */
const c: ParityCase = {
  kind: 'esm',
  setup: {
    files: {
      'node_modules/lodashy/package.json': JSON.stringify({ name: 'lodashy', main: 'index.js' }),
      'node_modules/lodashy/index.js': 'export default 1;\n',
      'package.json': JSON.stringify({
        type: 'module',
        imports: {
          '#gone': './dist/gone.js',
          '#here': './other.mjs',
          '#dep': 'built',
          '#none': 'nope',
          '#assets': './assets/',
          '#noassets': './noassets/',
          '#dir': './assets',
          '#slash': './other.mjs/',
          '#nofile': 'lodashy/no.js',
        },
      }),
      'assets/a.txt': 'a',
      'node_modules/bare/package.json': '{}',
      'other.mjs': 'export const x = 1;\n',
      'node_modules/built/package.json': JSON.stringify({
        name: 'built',
        exports: { '.': './dist/no.js', './*': './dist/*.js', './d': './dd/' },
      }),
    },
  },
  code: `
    console.log(import.meta.resolve('node:fs'));
    // Any node: specifier is returned VERBATIM — Node does not validate the
    // builtin exists at resolve time (only at import time).
    console.log(import.meta.resolve('node:zlibbbb'));
    const lodashUrl = import.meta.resolve('lodashy');
    console.log(lodashUrl.startsWith('file://'), lodashUrl.endsWith('/node_modules/lodashy/index.js'));
    const rel = import.meta.resolve('./other.mjs');
    console.log(rel.startsWith('file://'), rel.endsWith('/other.mjs'));
    // A path is never looked up: the URL of a file or directory that is not there, its query kept.
    const here = new URL('.', import.meta.url).href;
    for (const specifier of [
      './nope.mjs', '../nope.mjs', './nope/', './node_modules', './node_modules/', './no pe.mjs',
      './nope.mjs?a=1#b', './other.mjs?a', '/none/x.js', 'file:///none/y.mjs?q', here + 'z.mjs',
      'lodashy/nope.js', 'nope', 'nope/x.js', 'built', 'built/x', '#gone', '#here', '#dep', '#none', '#assets', '#noassets', '#dir', '#slash', '#nofile', 'built/d', 'bare/', new URL('./nope.mjs', here), new URL('./other.mjs', here),
    ])
      try {
        const url = import.meta.resolve(specifier);
        console.log(String(specifier).replace(here, ''), String(specifier).startsWith('..') ? url === new URL(specifier, here).href : url.replace(here, '<here>/'));
      } catch (error) {
        console.log(specifier, error.code, 'url' in error);
      }
    for (const specifier of ['built', '#gone', '#dep', '#none', '#assets', '#noassets', '#dir', '#slash', '#nofile', 'built/d', 'bare/'])
      await import(specifier).catch((error) => console.log(specifier, error.code, error.message.replace(/ imported from .*\\//, ' imported from ').replace(new URL(here).pathname, '<here>/')));
  `,
};

export default c;
