import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/**
 * A `package.json` that appears, changes or goes while a program runs, where Node reads it as it is
 * then. Where Node keeps what it found or did not: docs/backlog/runtime-js/package-json-kept-as-node.md.
 * Files asked for again. Run in a later turn: Node's `statCache` lives through the main module's own
 * run only.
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

  write('file.js', 'module.exports = 1');
  was = get('file');
  fs.rmSync(at('file.js'));
  forget();
  const missing = get('file.js');
  write('file.js', 'module.exports = 2');
  console.log('a file removed and written, another request:', was, missing, get('file.js'));

  write('found/a.js', 'module.exports = 1');
  was = answer(() => require.resolve(at('found/a.js')) && 'found');
  write('found/package.json', '{"type":"module"}');
  write('found/b.js', FORMAT);
  console.log('type appears beside a file only resolved:', was, get('found/b.js'));

  dir('A');
  was = ask('A', 'aa');
  pack('A/node_modules/aa', 'k.js', 'aa');
  console.log('no node_modules, then a package:', was, ask('A', 'aa'));

  pack('D/node_modules/dd', 'k.js', 'outer');
  dir('D/in/node_modules');
  was = await askImport('D/in', 'dd');
  pack('D/in/node_modules/dd', 'k.js', 'inner');
  console.log('import: a nearer package appears:', was, await askImport('D/in/sub', 'dd'));

  dir('E');
  was = await askImport('E', 'ee');
  pack('E/node_modules/ee', 'k.js', 'ee');
  console.log('import: no node_modules, then a package:', was, await askImport('E', 'ee'));

  pack('G/node_modules/gg', 'k.js', 'main');
  write('G/node_modules/gg/package.json', '{');
  was = ask('G', 'gg');
  write('G/node_modules/gg/package.json', '{"main":"k.js"}');
  console.log('package.json was broken:', was, ask('G/sub', 'gg'));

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
    ['a.cjs', ''], ['a.mjs', ''], ['a.json', '1'], ['bin', ''], ['a.foo', ''],
    ['a.js', '', 'resolve'], ['a.cjs', '', 'import'], ['a.mjs', '', 'import'],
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

  // A package goes after a file of it was loaded that has Node read no package.json.
  const goes = {
    'require of .cjs': (at) => require(path.join(root, at, 'a.cjs')),
    'require of .json': (at) => require(path.join(root, at, 'a.json')),
    'require.resolve': (at) => require.resolve(path.join(root, at, 'a.js')),
    'a hook in place of .js': unread['a hook in place of .js'],
    'a filled require.cache': unread['a filled require.cache'],
  };
  for (const [name, load] of Object.entries(goes)) {
    const at = 'L' + loaded++;
    for (const [file, text] of [['a.js', ''], ['a.cjs', ''], ['a.json', '1'], ['b.js', FORMAT]]) write(at + '/' + file, text);
    write(at + '/package.json', '{"type":"module"}');
    load(at);
    fs.rmSync(path.join(root, at, 'package.json'));
    console.log('package.json goes after', name + ':', get(at + '/b.js'));
  }

  // The nearer package has no file to load: Node looks no further.
  for (const [where, request] of [['M', 'pkg'], ['N', '#dep']]) {
    dir(where + '/node_modules/pkg');
    write(where + '/sub/node_modules/pkg/package.json', '{"main":"missing.js"}');
    write(where + '/sub/package.json', '{"imports":{"#dep":"pkg/missing.js"}}');
    was = ask(where + '/sub', request);
    pack(where + '/node_modules/pkg', 'k.js', 'main');
    console.log('a package installed above a broken one, asked by', request + ':', was, ask(where, 'pkg'));
  }

  write('O/a.js', 'module.exports = "file"');
  const { children } = module;
  Object.defineProperty(module, 'children', {
    configurable: true,
    get() {
      Object.defineProperty(module, 'children', { value: children, writable: true, configurable: true });
      pack('O', 'k.js', 'main');
      return children;
    },
  });
  console.log('package.json written by a getter while a file loads:', get('O/a.js'), get('O'));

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
  expectedPhysicalWorkers: 3,
  setup: {
    files: {
      'project/package.json': '{}',
      'project/main.cjs': program,
      'project/type.mjs': `import fs from 'node:fs'; fs.writeFileSync('typed/package.json', '{"type":"module"}');`,
      'project/typed/main.js': 'console.log(typeof module);',
      'project/untype.mjs': `import fs from 'node:fs'; fs.rmSync('untyped/package.json');`,
      'project/untyped/package.json': '{"type":"module"}',
      'project/untyped/main.js': 'console.log(typeof module);',
    },
  },
  code: `${RUN_NODE}(async () => {
    await run(['main.cjs']);
    await run(['--import', './type.mjs', 'typed/main.js']);
    await run(['--import', './untype.mjs', 'untyped/main.js']);
  })();`,
} satisfies ParityCase;
