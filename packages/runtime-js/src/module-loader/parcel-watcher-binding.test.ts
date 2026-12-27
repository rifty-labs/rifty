import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import '../builtins/index.ts';
import { createModuleLoader } from './loader.ts';

const BINDING = '@parcel/watcher-rifty-wasm32';
const WATCHER = '/app/node_modules/@parcel/watcher';

/** What `require('@parcel/watcher')` gives when the package's own code is `source`. */
function load(version: string, source: string, files: Record<string, string> = {}): unknown {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/app/main.js': "module.exports = require('@parcel/watcher');",
    [`${WATCHER}/package.json`]: JSON.stringify({ name: '@parcel/watcher', version }),
    [`${WATCHER}/index.js`]: source,
    ...files,
  });
  return createModuleLoader(vfs, { cwd: '/app' }).require('/app/main.js');
}

describe("the native binding of '@parcel/watcher' (ADR-0730)", () => {
  const asks = `module.exports = Object.keys(require('${BINDING}'));`;
  const names = ['writeSnapshot', 'getEventsSince', 'subscribe', 'unsubscribe'];

  it.each(['2.2.0', '2.6.0', '2.10.1'])("is rifty's own for %s", (version) => {
    expect(load(version, asks)).toEqual(names);
  });

  it('is the installed package where there is one', () => {
    const installed = `/app/node_modules/${BINDING}/index.js`;
    expect(load('2.6.0', asks, { [installed]: 'module.exports = { mine: 1 };' })).toEqual(['mine']);
  });

  it.each(['main', 'exports'])(
    'is not given for an installed package whose %s is not there',
    (key) => {
      const manifest = {
        [`/app/node_modules/${BINDING}/package.json`]: `{ "${key}": "./gone.js" }`,
      };
      for (const use of ['require', 'require.resolve'])
        expect(() => load('2.6.0', `${use}('${BINDING}')`, manifest)).toThrow(
          expect.objectContaining({ code: 'MODULE_NOT_FOUND' }),
        );
    },
  );

  it('is there for a program that carries the package in its own bundle', () => {
    expect(
      load('2.6.0', "module.exports = require('bundle');", {
        '/app/node_modules/bundle/package.json': '{ "name": "bundle", "version": "9.0.0" }',
        '/app/node_modules/bundle/index.js': asks,
      }),
    ).toEqual(names);
  });

  it('is refused by package and version where its functions are not known', () => {
    expect(() => load('3.0.0', asks)).toThrow('Not implemented: @parcel/watcher@3.0.0 (');
  });

  it.each(['2.0.7', '2.1.0'])(
    'is refused for %s, which looks for a build of its C++ code',
    (version) => {
      const files = { '/app/node_modules/node-gyp-build/index.js': 'module.exports = () => ({});' };
      const source = "module.exports = require('node-gyp-build')(__dirname);";
      expect(() => load(version, source, files)).toThrow(
        `Not implemented: @parcel/watcher@${version} (`,
      );
    },
  );

  it('leaves the build tool to every other package', () => {
    expect(
      load('2.6.0', "module.exports = require('addon');", {
        '/app/node_modules/addon/index.js': "module.exports = require('node-gyp-build');",
        '/app/node_modules/addon/package.json': '{ "name": "addon", "version": "2.1.0" }',
        '/app/node_modules/node-gyp-build/index.js': "module.exports = 'tool';",
      }),
    ).toBe('tool');
  });

  it('has a name `require` takes: a module of rifty, no file', () => {
    const source = `
      const { Module, createRequire, registerHooks } = require('node:module');
      const name = require.resolve('${BINDING}');
      const again = createRequire(__filename);
      const own = require(name);
      const seen = [name, own === require('${BINDING}'), again.resolve('${BINDING}') === name, again(name) === own,
        module.require('${BINDING}') === own, Module._load('${BINDING}', module) === own];
      registerHooks({ resolve: (request, context, next) => next(request, context) });
      module.exports = [...seen, require.resolve('${BINDING}') === name];`;
    expect(load('2.6.0', source)).toEqual([
      'rifty:parcel-watcher',
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it('is no package to `import`, as one that is not installed', async () => {
    const answer = load('2.6.0', `module.exports = import('${BINDING}');`);
    await expect(answer).rejects.toMatchObject({ code: 'ERR_MODULE_NOT_FOUND' });
  });

  it('is no module of Node', () => {
    const source = `
      const { builtinModules, isBuiltin } = require('node:module');
      const names = ['${BINDING}', 'rifty:parcel-watcher', 'node:rifty:parcel-watcher'];
      module.exports = [
        builtinModules.filter((name) => name.includes('parcel')),
        names.map(isBuiltin),
        names.map((name) => process.getBuiltinModule(name)),
      ];`;
    const none = undefined;
    expect(load('2.6.0', source)).toEqual([[], [false, false, false], [none, none, none]]);
    expect(() => load('2.6.0', "require('node:rifty:parcel-watcher')")).toThrow();
  });
});
