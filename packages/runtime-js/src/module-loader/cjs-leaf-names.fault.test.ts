import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { loadBuiltin } from '../builtins/index.ts';
import { createCjsInteropAuthority } from './cjs-interop-authority.ts';
import { ModuleRegistry } from './registry.ts';
import { createResolver } from './resolver.ts';

function fixture() {
  const vfs = new MemoryFsSync();
  const resolver = createResolver(vfs);
  const interop = createCjsInteropAuthority({
    registry: new ModuleRegistry(),
    resolver,
    loadBuiltin(id) {
      const builtin = loadBuiltin(id);
      if (!builtin) throw new Error(id);
      return builtin;
    },
  });
  const names = () => interop.staticImportNames(resolver.readResolved('/leaf.cjs'));
  return { vfs, interop, names };
}

describe('CJS leaf static names', () => {
  it('reuses one name set across candidate lookups until invalidation', () => {
    const { vfs, interop, names } = fixture();
    vfs.loadFixture({ '/leaf.cjs': 'exports.x = 1; exports.y = 2;' });
    const first = names();
    expect(first).toEqual(new Set(['default', 'module.exports', 'x', 'y']));
    expect(names()).toBe(first);
    interop.invalidate('/leaf.cjs');
    const second = names();
    expect(second).not.toBe(first);
    interop.invalidate();
    expect(names()).not.toBe(second);
  });

  it('poisoned-cache: same path changes names and then gains a re-export', () => {
    const { vfs, names } = fixture();
    vfs.loadFixture({ '/leaf.cjs': 'exports.old = 1;' });
    const first = names();
    vfs.loadFixture({ '/leaf.cjs': 'exports.new = 1;' });
    expect(names()).toEqual(new Set(['default', 'module.exports', 'new']));
    vfs.loadFixture({
      '/leaf.cjs': "module.exports = require('./child.cjs');",
      '/child.cjs': 'exports.child = 1;',
    });
    expect(names()).toEqual(new Set(['default', 'module.exports', 'child']));
    vfs.loadFixture({ '/child.cjs': 'exports.fresh = 2;' });
    expect(names()).toEqual(new Set(['default', 'module.exports', 'fresh']));
    expect(first).toEqual(new Set(['default', 'module.exports', 'old']));
  });
});
