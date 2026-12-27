import type { ParityCase } from '../../src/types.ts';

/** Programs that make, remove or replace a file between two `require`s: in the main's body, in an imported one's, in a timer. */
const changes = `const fs = require('node:fs'), path = require('node:path');
const code = (f) => { try { return String(f()).replaceAll(__dirname, ''); } catch (e) { return e.code; } };
const run = (tag) => {
  const root = path.join(__dirname, process.argv[2] ?? 'imported', tag);
  const at = (p) => root + '/' + p;
  const w = (p, text) => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), 'module.exports = ' + JSON.stringify(text)); };
  // Another spelling of the same file: the request's own memo does not answer.
  const again = (p) => require(root + '/./' + p), found = (p) => require.resolve(root + '/./' + p);
  const row = (name, before, change, after) => { const a = code(before); change(); console.log(tag, name, '|', a, '|', code(after)); };
  const forget = () => { for (const file of Object.keys(require.cache)) if (file !== __filename) delete require.cache[file]; };

  w('gone.js', 1);
  row('removed, resolved', () => require(at('gone.js')), () => fs.rmSync(at('gone.js')), () => found('gone.js'));
  w('read.js', 1);
  row('removed, loaded anew', () => require(at('read.js')), () => { fs.rmSync(at('read.js')); forget(); }, () => again('read.js'));
  w('dir', 'file');
  row('a file made a directory', () => require(at('dir')), () => { fs.rmSync(at('dir')); w('dir/index.js', 'directory'); }, () => again('dir'));
  w('ext.js', 'js'); w('ext.json', 'json');
  row('.js removed beside .json', () => require(at('ext')), () => fs.rmSync(at('ext.js')), () => found('ext'));
  row('made after a miss', () => require(at('late.js')), () => w('late.js', 'late'), () => require(at('late.js')));
  row('directory made after a miss', () => require(at('late')), () => w('late/index.js', 'late'), () => found('late/'));
  fs.writeFileSync(at('near.json'), '"json"');
  row('.js made beside .json', () => require(at('near')), () => w('near.js', 'js'), () => again('near'));

  w('ask.js', ''); w('in/ask.js', ''); w('node_modules/m/index.js', 'far'); w('in/node_modules/m/index.js', 'near');
  fs.writeFileSync(at('in/ask.js'), 'module.exports = (r) => require.resolve(r)');
  row('nearer node_modules removed', () => require(at('in/ask.js'))('m'), () => fs.rmSync(at('in/node_modules'), { recursive: true }), () => require(at('in/ask.js'))('m/'));
  w('x/node_modules/e/a.js', 'a');
  fs.writeFileSync(at('x/node_modules/e/package.json'), '{"exports":{".":"./a.js","./b":"./a.js"}}');
  fs.writeFileSync(at('x/package.json'), '{"imports":{"#a":"./a.js","#b":"./a.js"}}');
  w('x/a.js', 'a'); fs.writeFileSync(at('x/ask.js'), 'module.exports = (r) => require.resolve(r)');
  row('target of exports removed', () => require(at('x/ask.js'))('e'), () => fs.rmSync(at('x/node_modules/e/a.js')), () => require(at('x/ask.js'))('e/b'));
  w('x/node_modules/plain/a.js', 'a');
  row('file of a package without exports removed', () => require(at('x/ask.js'))('plain/a.js'), () => fs.rmSync(at('x/node_modules/plain/a.js')), () => require(at('x/ask.js'))('plain/a'));
  setTimeout(() => {
    for (const request of ['e/b', 'plain/a']) console.log(tag, request, 'later |', code(() => require(at('x/ask.js'))(request)));
  });
  row('target of imports removed', () => require(at('x/ask.js'))('#a'), () => fs.rmSync(at('x/a.js')), () => require(at('x/ask.js'))('#b'));
};
run('body');
setTimeout(run, 0, 'timer');`;

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  setup: {
    files: {
      'project/package.json': '{}',
      'project/changes.cjs': changes,
      'project/import.mjs': `import './changes.cjs';`,
    },
  },
  code: `const { execFile } = require('node:child_process');
execFile('node', ['changes.cjs', 'main'], (error, out, err) => {
  console.log(out, err, error?.code);
  execFile('node', ['import.mjs'], (error, out, err) => console.log(out, err, error?.code));
});`,
} satisfies ParityCase;
