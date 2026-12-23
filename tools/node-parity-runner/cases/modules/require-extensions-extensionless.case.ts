import type { ParityCase } from '../../src/types.ts';

// `require('./x')` tries the live keys of `Module._extensions` in order (ts-node, CoffeeScript,
// `@babel/register`): files, `index` files, a package's `main`.
const c: ParityCase = {
  setup: {
    files: {
      'target.coffee': 'target',
      'both.coffee': 'coffee',
      'both.json': '"json"',
      'unseen.coffee': 'unseen',
      'late.first': 'first',
      'late.second': 'second',
      'dir/index.coffee': 'dir index',
      'node_modules/pkg/package.json': '{"main":"lib/entry"}',
      'node_modules/pkg/lib/entry.coffee': 'package main',
      'node_modules/flat.coffee': 'flat',
    },
  },
  code: `
    const path = require('path');
    const run = (name) => { try { return require(name); } catch (e) { return e.code; } };
    const row = (label, value) => console.log(label, JSON.stringify(value));
    const load = (tag) => (m, f) => { m.exports = tag + ':' + path.relative(__dirname, f); };
    row('before', [run('./target'), run('./dir'), run('pkg')]);
    require.extensions['.coffee'] = load('coffee');
    row('registered', ['./target', './both', './dir', 'pkg', 'flat', './dir/'].map(run));
    row('resolve', path.relative(__dirname, require.resolve('./target')));
    row('createRequire', require('module').createRequire(__filename).resolve('./target') === require.resolve('./target'));
    require.extensions['.second'] = load('second');
    require.extensions['.first'] = load('first');
    row('order', run('./late'));
    delete require.extensions['.coffee'];
    delete require.cache[path.join(__dirname, 'node_modules/flat.coffee')];
    row('deleted', run('./unseen'));
  `,
};

export default c;
