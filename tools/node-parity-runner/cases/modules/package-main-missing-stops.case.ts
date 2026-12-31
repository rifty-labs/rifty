import type { ParityCase } from '../../src/types.ts';

/** F20: a package whose `main` names no file (no `index.js`) stops the search; a copy further on is not run. */
const broken = '{"name":"hidden","version":"2.0.0","main":"dist/index.js"}';
const tell = (who: string) =>
  `const text = (v) => String(v).replaceAll(process.cwd(), '<cwd>');
try { console.log('${who}', require('hidden')); } catch (e) { console.log('${who}', e.code, text(e.message.split('\\n')[0])); }`;
const files: Record<string, string> = {
  // Another copy in NODE_PATH.
  'project/a/node_modules/hidden/package.json': broken,
  'project/a/main.cjs': tell('NODE_PATH'),
  'project/global/hidden/index.js': "module.exports = 'other copy (NODE_PATH)';",
  // Another copy in a parent's node_modules, for `require` and `import`.
  'project/b/sub/node_modules/hidden/package.json': broken,
  'project/b/sub/main.cjs': tell('parent'),
  'project/b/sub/main.mjs': `const text = (v) => String(v).replaceAll(process.cwd(), '<cwd>');
try { console.log('import', (await import('hidden')).default); } catch (e) { console.log('import', e.code, text(e.message)); }`,
  'project/b/node_modules/hidden/index.js': "module.exports = 'other copy (parent node_modules)';",
  // No other copy.
  'project/c/node_modules/hidden/package.json': broken,
  'project/c/main.cjs': tell('none'),
  // An `index.js` beside the broken `main` answers, as in Node.
  'project/d/node_modules/hidden/package.json': broken,
  'project/d/node_modules/hidden/index.js': "module.exports = 'its index.js';",
  'project/d/main.cjs': tell('index'),
  // A `main` that is no string is none: the search goes on.
  'project/e/sub/node_modules/hidden/package.json': '{"name":"hidden","main":["dist/index.js"]}',
  'project/e/sub/main.cjs': tell('no string'),
  'project/e/node_modules/hidden/index.js': "module.exports = 'other copy (parent node_modules)';",
  // Nor does `import` take `module` in its place.
  'project/f/node_modules/hidden/package.json':
    '{"name":"hidden","main":["a.js"],"module":"m.mjs"}',
  'project/f/node_modules/hidden/m.mjs': "export default 'its module';",
  'project/f/node_modules/hidden/index.js': "module.exports = 'its index.js';",
  'project/f/main.mjs': "import hidden from 'hidden'; console.log('no string, import', hidden);",
};
const runs: [string, string, Record<string, string>?][] = [
  ['a', 'main.cjs', { NODE_PATH: '<cwd>/global' }],
  ['b/sub', 'main.cjs'],
  ['b/sub', 'main.mjs'],
  ['c', 'main.cjs'],
  ['d', 'main.cjs'],
  ['e/sub', 'main.cjs'],
  ['f', 'main.mjs'],
];

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  setup: { files },
  code: `
const cp = require('node:child_process');
const top = process.cwd();
const run = ([dir, main, env = {}]) => new Promise((done) => {
  const extra = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v.replace('<cwd>', top)]));
  const child = cp.spawn('node', [main], { cwd: dir, env: { ...process.env, NODE_PATH: '', ...extra } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', (code) => done(console.log(out.trim().replaceAll(top, '<top>'), 'exit', code)));
});
(async () => { for (const r of ${JSON.stringify(runs)}) await run(r); })();`,
} satisfies ParityCase;
