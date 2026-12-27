import type { ParityCase } from '../../src/types.ts';

/** What a process keeps of a package.json when the tree changes under it: that a module which called `require` had none. */
export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: {
    files: {
      'project/package.json': '{}',
      'project/kept.cjs': `const fs = require('node:fs'), path = require('node:path'), { createRequire } = require('node:module');
const root = path.join(process.cwd(), 't'); let n = 0;
const T = (f) => { try { return f(); } catch (e) { return e.code ?? e.name; } };
const put = (d, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); } return d; };
const P = { main: { 'node_modules/foo/package.json': '{"main":"lib.js"}', 'node_modules/foo/lib.js': 'module.exports="lib"' }, exports: { 'node_modules/foo/package.json': '{"exports":"./lib.js"}', 'node_modules/foo/lib.js': 'module.exports="lib"' }, type: { 'node_modules/foo/package.json': '{"type":"module","main":"lib.js"}', 'node_modules/foo/lib.js': 'export default "lib"' } };
const dir = (files) => put(path.join(root, 'c' + n++), files);
const cases = {
  'negative: node_modules dir appears nearer, other request': [{ 'node_modules/p/index.js': '', 'node_modules/q/index.js': '', 'in/a': '' }, (r, d, o) => { const q = createRequire(d + '/in/x.js'); o.push(path.relative(d, q.resolve('p'))); fs.mkdirSync(d + '/in/node_modules/q', { recursive: true }); fs.writeFileSync(d + '/in/node_modules/q/index.js', ''); o.push(path.relative(d, q.resolve('q'))); }],
  'asked from s, then its package.json written: type': [{ 's/x.js': '', 's/z.js': 'module.exports = 1' }, (r, d, o) => { const q = createRequire(d + '/s/r.js'); q('./x.js'); fs.writeFileSync(d + '/s/package.json', '{"type":"module"}'); o.push(T(() => 'z: ' + q('./z.js'))); }],
  'asked from s, then written: own name, by require and from a directory below': [{ 's/x.js': '', 's/c.js': '' }, (r, d, o) => { const q = createRequire(d + '/s/r.js'); q('./x.js'); fs.writeFileSync(d + '/s/package.json', '{"name":"me","exports":"./c.js"}'); o.push(T(() => q('me')), T(() => createRequire(d + '/s/in/r.js')('me'))); }],
  'package.json main changed; asked as ./x/../p': [{ 'p/package.json': '{"main":"a.js"}', 'p/a.js': '', 'p/b.js': '', 'x/a': '' }, (r, d, o) => { o.push(path.relative(d, r.resolve('./p'))); fs.writeFileSync(d + '/p/package.json', '{"main":"b.js"}'); o.push(path.relative(d, r.resolve('./x/../p'))); }],
  'scope never looked, created, then looked': [{ 's/z.js': 'module.exports = 1' }, (r, d, o) => { fs.writeFileSync(d + '/s/package.json', '{"type":"module"}'); o.push(T(() => 'z: ' + r('./s/z.js'))); }],
  'broken package.json, mended; z.js': [{ 's/package.json': '{', 's/z.js': 'module.exports = 1' }, (r, d, o) => { o.push(T(() => 'z: ' + r('./s/z.js'))); fs.writeFileSync(d + '/s/package.json', '{"type":"commonjs"}'); o.push(T(() => 'z: ' + r('./s/z.js'))); }],
};
for (const [name, [files, run]] of Object.entries(cases)) { const d = dir(files), o = []; run(createRequire(d + '/r.js'), d, o); console.log(name, o.join(' | ')); }
(async () => {
  // No node_modules yet.
  for (const [kind, files] of Object.entries(P)) for (const how of ['require', 'import', 'resolve']) {
    const d = put(path.join(root, 'd' + n++), { 'i.mjs': 'export const i = (s) => import(s);' });
    const r = createRequire(d + '/x.js'), { i } = await import(d + '/i.mjs');
    const ask = { require: () => T(() => { const v = r('foo'); return v.default ?? v; }), import: () => i('foo').then((m) => m.default, (e) => e.code), resolve: () => T(() => path.relative(d, r.resolve('foo'))) }[how];
    const a = await ask(); put(d, files); console.log(kind.padEnd(8), how.padEnd(8), a, '|', await ask());
  }
  // exists remembered, then replaced by an upgrade
  const d = put(path.join(root, 'u'), { 'node_modules/foo/package.json': '{"main":"a.js"}', 'node_modules/foo/a.js': 'module.exports="v1"' }), r = createRequire(d + '/x.js');
  const v1 = r('foo'); fs.rmSync(d + '/node_modules/foo', { recursive: true }); put(d, { 'node_modules/foo/package.json': '{"main":"b.js"}', 'node_modules/foo/b.js': 'module.exports="v2"' }); for (const k of Object.keys(r.cache)) if (k.startsWith(d)) delete r.cache[k];
  console.log('upgraded in place, require.cache cleared:', v1, '|', T(() => r('foo')), '| from another directory:', T(() => createRequire(d + '/in/x.js')('foo')));
})();`,
    },
  },
  code: `require('node:child_process').execFile('node', ['kept.cjs'], (error, out, err) => console.log(out, err, error?.code));`,
} satisfies ParityCase;
