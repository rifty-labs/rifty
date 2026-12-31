/** The embedder's own `loader.require` and `loader.invalidate` once a program has replaced a member of `Module`. */
import '../../src/builtins/index.ts';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createModuleLoader } from '../../src/module-loader/loader.ts';

function program() {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/work/patch.js':
      "const M = require('module'); const { _load } = M; M._load = function () { return _load.apply(this, arguments); };",
    '/work/b.js': "module.exports = 'b';",
    '/work/node_modules/p/package.json': '{"main":"./one.js"}',
    '/work/node_modules/p/one.js': "module.exports = 'one';",
    '/work/node_modules/p/two.js': "module.exports = 'two';",
  });
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  loader.require('./patch.js');
  return { loader, vfs };
}

it('`loader.require` resolves from a directory as before the replacement', () => {
  const { loader } = program();
  expect([loader.require('./b.js'), loader.require('p')]).toEqual(['b', 'one']);
  expect(loader.require('../b.js', '/work/node_modules')).toBe('b');
});

it('`loader.invalidate()` forgets where a package was found', () => {
  const { loader, vfs } = program();
  expect(loader.require('p')).toBe('one');
  vfs.writeFileSync('/work/node_modules/p/package.json', '{"main":"./two.js"}');
  loader.invalidate();
  expect(loader.require('p')).toBe('two');
});

it("a replaced `Module.prototype.require` answers `loader.require`, as a file's `require` (F12)", () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    // require-in-the-middle's shape: only the prototype's `require`.
    '/work/hook.js': `const M = require('module');
const own = M.prototype.require;
M.prototype.require = function (id) {
  const exports = own.apply(this, arguments);
  return id === 'p' || id === 'path' ? { hookedAs: id } : exports;
};`,
    '/work/inside.js': "module.exports = [require('p'), require('path')];",
    '/work/node_modules/p/index.js': "module.exports = 'p';",
  });
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  loader.require('./hook.js');
  const tagged = [{ hookedAs: 'p' }, { hookedAs: 'path' }];
  expect(loader.require('./inside.js')).toEqual(tagged);
  expect([loader.require('p'), loader.require('path', '/work/x.js')]).toEqual(tagged);
});
