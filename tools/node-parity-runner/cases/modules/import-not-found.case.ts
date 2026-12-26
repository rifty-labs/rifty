import type { ParityCase } from '../../src/types.ts';

/** An `import` that finds nothing: Node's codes, texts, `url`, and no `requireStack`. */
const c: ParityCase = {
  kind: 'esm',
  setup: {
    files: {
      'cfg.ts': 'export {};\n',
      'dir/index.ts': 'export {};\n',
      'node_modules/bare/readme.md': '',
      'node_modules/plain/package.json': '{ "name": "plain" }',
      'node_modules/gone/package.json': '{ "name": "gone", "main": "lib/gone.js" }',
      'node_modules/@s/p/package.json': '{ "name": "@s/p" }',
      'static.mjs': "import './nope.mjs';\n",
    },
  },
  code: `
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/'));
const text = (v) => String(v).replaceAll(here, '<url>').replaceAll(import.meta.dirname, '<dir>');
for (const id of ['./cfg', './cfg.js', './nope.mjs', '/abs/nope.js', 'file:///q/nope.js', './static.mjs', './dir', './dir/', './nope/',
  'nopkg', 'nopkg/sub', '@s/nope/x', 'bare', 'bare/x', 'plain', 'plain/x', 'gone', 'gone/x', '@s/p', '@s/p/x']) {
  try { await import(id); console.log(id, 'loaded'); } catch (e) {
    console.log(id, e.name, e.code, text(e.message), text(e.url), Object.keys(e).join(), 'requireStack' in e);
  }
}
try { import.meta.resolve('nopkg'); } catch (e) { console.log(e.code, text(e.message)); }
`,
};

export default c;
