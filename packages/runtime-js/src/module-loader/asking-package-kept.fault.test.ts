/**
 * Fault: a package.json appears in a module's directory after the module asked, no invalidate (a guest
 * write). Node 24.16.0 keeps the miss its first walk read (`GetPackageJSON` caches a file it could not
 * open), whatever the module's first request: parity `require-package-json-later.case.ts`.
 */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { type ModuleLoader, createModuleLoader } from './loader.ts';
import '../builtins/index.ts';

const FIRST = {
  '#imports': 'require("#a")',
  'require.resolve with paths': 'require.resolve("a", { paths: [__dirname] })',
  'its own filename': 'require(__filename)',
};
const drop = {
  'invalidate()': (loader: ModuleLoader) => loader.invalidate(),
  'forgetProgram()': (loader: ModuleLoader) => loader.resolver.forgetProgram(),
};

function program(first: string) {
  const fs = new MemoryFsSync();
  fs.loadFixture({
    '/app/package.json': '{"name":"root","imports":{"#a":"./a.cjs"}}',
    '/app/a.cjs': 'module.exports = "a"',
    '/app/node_modules/a/index.js': 'module.exports = "installed a"',
    '/app/node_modules/me/index.js': 'module.exports = "installed me"',
    '/app/sub/b.cjs': 'module.exports = "local b"',
    '/app/sub/y.js': 'module.exports = "y as CommonJS"',
    '/app/sub/x.cjs': `exports.first = () => ${first}; exports.ask = (r) => require(r);`,
  });
  const loader = createModuleLoader(fs);
  const x = loader.require('/app/sub/x.cjs', '/') as { first(): void; ask(r: string): unknown };
  x.first();
  return { fs, loader, ask: x.ask };
}

describe.each(Object.entries(FIRST))('first request %s, package.json written after', (_, first) => {
  it('keeps the miss: its name is the installed package', () => {
    const { fs, ask } = program(first);
    fs.loadFixture({ '/app/sub/package.json': '{"name":"me","exports":"./b.cjs"}' });
    expect(ask('me')).toBe('installed me');
  });

  it('keeps the miss: a sibling .js stays CommonJS', () => {
    const { fs, ask } = program(first);
    fs.loadFixture({ '/app/sub/package.json': '{"type":"module"}' });
    expect(ask('./y.js')).toBe('y as CommonJS');
  });

  it.each(Object.entries(drop))('reads it after %s', (_, forget) => {
    const { fs, loader, ask } = program(first);
    fs.loadFixture({ '/app/sub/package.json': '{"name":"me","exports":"./b.cjs"}' });
    forget(loader);
    expect(ask('me')).toBe('local b');
  });
});

// A known gap, as before F08: Node holds that `node_modules/late` had no package.json and finds neither
// (docs/backlog/runtime-js/package-json-kept-as-node.md); one with an `index.js`: the parity case.
it.each([
  ['main', '{"main":"lib/i.js"}'],
  ['exports', '{"exports":"./lib/i.js"}'],
])('a package with %s installed after a failed require of it is found', (_, manifest) => {
  const { fs, ask } = program('undefined');
  expect(() => ask('late')).toThrow("Cannot find module 'late'");
  fs.loadFixture({
    '/app/node_modules/late/package.json': manifest,
    '/app/node_modules/late/lib/i.js': 'module.exports = "late"',
  });
  expect(ask('late')).toBe('late');
});
