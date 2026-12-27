import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/**
 * What a process keeps of a `package.json` it asked for: its text, and that none was there, for
 * good; a broken one not. Files it asks for again. Run in a later turn: Node's `statCache` lives
 * through the main module's own run only.
 */
const program = `
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve('kept');
const at = (file) => path.join(root, file);
const write = (file, text) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true });
  fs.writeFileSync(at(file), text);
};
const dir = (name) => fs.mkdirSync(at(name), { recursive: true });
const answer = (ask) => { try { return String(ask()); } catch (e) { return e.code || e.name; } };
const forget = () => { for (const key of Object.keys(require.cache)) if (key.startsWith(root)) delete require.cache[key]; };
const get = (file) => answer(() => require(at(file)));
let asked = 0;
const ask = (from, name) => {
  const file = from + '/ask' + asked++ + '.js';
  write(file, 'module.exports = () => require(' + JSON.stringify(name) + ')');
  return answer(require(at(file)));
};
const askImport = async (from, name) => {
  const file = from + '/ask' + asked++ + '.mjs';
  write(file, 'export const go = () => import(' + JSON.stringify(name) + ')');
  const { go } = await import(require('node:url').pathToFileURL(at(file)).href);
  return go().then((m) => String(m.default), (e) => e.code || e.name);
};
const pack = (where, main, text) => {
  write(where + '/package.json', JSON.stringify({ main }));
  write(where + '/' + main, 'module.exports = ' + JSON.stringify(text));
};
const FORMAT = 'module.exports = typeof module';

setTimeout(async () => {
  let was = get('late');
  write('late.js', 'module.exports = 1');
  console.log('a file appears after a failed require:', was, get('late'));

  pack('main', 'x.js', 'x');
  write('main/y.js', 'module.exports = "y"');
  was = get('main');
  write('main/package.json', '{"main":"y.js"}');
  forget();
  console.log('main changed, another request:', was, get('main/'));

  write('none/index.js', 'module.exports = "index"');
  was = get('none');
  pack('none', 'y.js', 'y');
  forget();
  console.log('package.json appears, another request:', was, get('none/'));

  write('gone/index.js', 'module.exports = "index"');
  pack('gone', 'y.js', 'y');
  was = get('gone');
  fs.rmSync(at('gone/package.json'));
  forget();
  console.log('package.json removed, another request:', was, get('gone/'));

  write('file.js', 'module.exports = 1');
  was = get('file');
  fs.rmSync(at('file.js'));
  forget();
  const missing = get('file.js');
  write('file.js', 'module.exports = 2');
  console.log('a file removed and written, another request:', was, missing, get('file.js'));

  write('type/a.js', FORMAT);
  was = get('type/a.js');
  write('type/package.json', '{"type":"module"}');
  write('type/b.js', FORMAT);
  write('type/in/b.js', FORMAT);
  console.log('type appears above a loaded file:', was, get('type/b.js'), get('type/in/b.js'));

  write('found/a.js', 'module.exports = 1');
  was = answer(() => require.resolve(at('found/a.js')) && 'found');
  write('found/package.json', '{"type":"module"}');
  write('found/b.js', FORMAT);
  console.log('type appears beside a file only resolved:', was, get('found/b.js'));

  dir('A');
  was = ask('A', 'aa');
  pack('A/node_modules/aa', 'k.js', 'aa');
  console.log('no node_modules, then a package:', was, ask('A', 'aa'));

  dir('B/node_modules');
  was = ask('B', 'bb');
  pack('B/node_modules/bb', 'k.js', 'bb');
  console.log('node_modules, then a package:', was, ask('B', 'bb'));

  pack('C/node_modules/cc', 'k.js', 'outer');
  dir('C/in/node_modules');
  was = ask('C/in', 'cc');
  pack('C/in/node_modules/cc', 'k.js', 'inner');
  console.log('require: a nearer package appears:', was, ask('C/in/sub', 'cc'));

  pack('D/node_modules/dd', 'k.js', 'outer');
  dir('D/in/node_modules');
  was = await askImport('D/in', 'dd');
  pack('D/in/node_modules/dd', 'k.js', 'inner');
  console.log('import: a nearer package appears:', was, await askImport('D/in/sub', 'dd'));

  dir('E');
  was = await askImport('E', 'ee');
  pack('E/node_modules/ee', 'k.js', 'ee');
  console.log('import: no node_modules, then a package:', was, await askImport('E', 'ee'));

  write('F/node_modules/ff/index.js', 'module.exports = "index"');
  dir('F/node_modules/ff/package.json');
  was = ask('F', 'ff');
  fs.rmdirSync(at('F/node_modules/ff/package.json'));
  pack('F/node_modules/ff', 'k.js', 'main');
  console.log('package.json was a directory:', was, ask('F/sub', 'ff'));

  pack('G/node_modules/gg', 'k.js', 'main');
  write('G/node_modules/gg/package.json', '{');
  was = ask('G', 'gg');
  write('G/node_modules/gg/package.json', '{"main":"k.js"}');
  console.log('package.json was broken:', was, ask('G/sub', 'gg'));

  write('H/node_modules/hh/lib/a.js', FORMAT);
  was = get('H/node_modules/hh/lib/a.js');
  pack('H/node_modules/hh', 'k.js', 'main');
  console.log('no package.json as a scope, then as a package:', was, ask('H', 'hh'));

  write('I/a.js', 'module.exports = require');
  const own = require(at('I/a.js'));
  write('I/b.js', 'module.exports = "file"');
  fs.rmSync(at('I/a.js'));
  dir('I/a.js');
  console.log('the asking file is a directory now:', answer(() => own('./b.js')));

  write('J/package.json', '{"imports":{"#dep":"jj"}}');
  dir('J/node_modules');
  was = ask('J', '#dep');
  pack('J/node_modules/jj', 'k.js', 'jj');
  console.log('a package behind #dep appears:', was, ask('J', '#dep'));

  // Loads one file of a new directory, then writes a package.json beside it.
  let loaded = 0;
  const beside = async (file, text, by) => {
    const at = 'L' + loaded++;
    write(at + '/' + file, text);
    if (by === 'import') await import(require('node:url').pathToFileURL(path.join(root, at, file)).href);
    else if (by === 'resolve') require.resolve(path.join(root, at, file));
    else require(path.join(root, at, file));
    pack(at, 'k.js', 'main');
    return get(at);
  };
  const files = [
    ['a.js', ''], ['a.cjs', ''], ['a.mjs', ''], ['a.json', '1'], ['bin', ''], ['a.foo', ''],
    ['a.js', '', 'resolve'], ['a.js', '', 'import'], ['a.cjs', '', 'import'], ['a.mjs', '', 'import'],
    ['bin', '', 'import'],
  ];
  // Files the \`.js\` handler never gets, and directories asked for as \`import\` asks.
  const js = require.extensions['.js'];
  const unread = {
    'a hook in place of .js': (at) => {
      require.extensions['.js'] = (m, file) => m._compile('module.exports = "hook"', file);
      try { return require(path.join(root, at, 'a.js')); } finally { require.extensions['.js'] = js; }
    },
    'a filled require.cache': (at) => {
      const file = path.join(root, at, 'a.js');
      require.cache[file] = { loaded: true, exports: 'cache' };
      try { return require(file); } finally { delete require.cache[file]; }
    },
    'a re-export not taken': async (at, above) => {
      write(above + '/ask.cjs', 'if (false) module.exports = require("./node_modules/pkg/out/a.js"); exports.b = "barrel";');
      return (await import(require('node:url').pathToFileURL(path.join(root, above, 'ask.cjs')).href)).default.b;
    },
    'import of the directory': async (at, above) => {
      write(above + '/ask.mjs', 'export default () => import("./node_modules/pkg/out")');
      return (await import(require('node:url').pathToFileURL(path.join(root, above, 'ask.mjs')).href)).default();
    },
    '#name of the directory': (at, above) => {
      write(above + '/package.json', '{"imports":{"#gen":"pkg/out"}}');
      write(above + '/ask.cjs', 'module.exports = require');
      return require(path.join(root, above, 'ask.cjs'))('#gen');
    },
  };
  for (const [name, load] of Object.entries(unread)) {
    const above = 'L' + loaded++;
    const at = above + '/node_modules/pkg/out';
    write(at + '/a.js', '');
    let first;
    try { first = await load(at, above); } catch (e) { first = 'refused'; }
    pack(at, 'k.js', 'main');
    console.log('package.json appears after', name + ':', first, get(at));
  }

  const all = async (how) => {
    for (const [file, text, by = 'require'] of files) {
      console.log('package.json appears beside a file', how, by, file, await beside(file, text, by));
    }
  };
  await all('loaded by');
  const hooks = require('node:module').registerHooks({ resolve: (s, c, next) => next(s, c), load: (u, c, next) => next(u, c) });
  await all('under hooks, by');
  hooks.deregister();

  fs.rmSync(root, { recursive: true });
}, 1);
`;

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: { files: { 'project/package.json': '{}', 'project/main.cjs': program } },
  code: `${RUN_NODE}run(['main.cjs']);`,
} satisfies ParityCase;
