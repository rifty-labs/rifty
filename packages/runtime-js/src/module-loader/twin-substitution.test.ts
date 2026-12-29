import { NotImplementedError } from '@riftydev/io';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { importNodeMain } from '../builtins/node-entry-main.ts';
import { installNodeStartupOptions } from '../internal/node-startup-options.ts';
import { createModuleLoader } from './loader.ts';
import {
  type TwinRedirectEvent,
  type TwinRedirectRule,
  type TwinSubstitution,
  type TwinSubstitutionOptions,
  createTwinSubstitutionHook,
} from './twin-substitution.ts';
import '../builtins/index.ts';

const encoder = new TextEncoder();

const twins =
  (options: TwinSubstitutionOptions): TwinSubstitution =>
  (vfs) =>
    createTwinSubstitutionHook(vfs, options);

function writeText(vfs: MemoryFsSync, path: string, content: string): void {
  const idx = path.lastIndexOf('/');
  if (idx > 0) vfs.mkdirSync(path.slice(0, idx), { recursive: true });
  vfs.writeFileSync(path, encoder.encode(content));
}

function writePkg(
  vfs: MemoryFsSync,
  root: string,
  pkgJson: Record<string, unknown>,
  files: Record<string, string>,
): void {
  writeText(vfs, `${root}/package.json`, JSON.stringify(pkgJson, null, 2));
  for (const [rel, content] of Object.entries(files)) {
    writeText(vfs, `${root}/${rel}`, content);
  }
}

const CATALOGUE: readonly TwinRedirectRule[] = [
  {
    packageName: 'pkg-native',
    admittedRange: '>=1.2.0 <2.0.0',
    redirects: {
      'lib/main.js': 'lib/main.js',
      'bin/cli.js': 'bin/cli.js',
    },
    twin: { packageName: 'pkg-native-wasm', version: 'same-as-trigger' },
  },
  {
    packageName: '@scope/pkg-hybrid',
    admittedRange: '^3.1.0',
    redirects: {
      'dist/native.js': 'dist/native.js',
    },
    twin: { packageName: '@scope/pkg-hybrid-wasm', version: 'same-as-trigger' },
  },
];

function createTrees(
  layout: 'npm' | 'pnpm',
  version = '1.5.0',
): {
  vfs: MemoryFsSync;
  twinRootFor: (name: string, ver: string) => string | null;
} {
  const vfs = new MemoryFsSync();
  vfs.mkdirSync('/project/node_modules/.bin', { recursive: true });
  writeText(vfs, '/project/package.json', JSON.stringify({ name: 'app', private: true }));

  const nativePkgFiles = {
    'lib/main.js': "throw new Error('NATIVE_PKG_NATIVE_UNSUPPORTED');\n",
    'lib/pure.js': "exports.pure = 'from-original-tree';\n",
    'bin/cli.js': "throw new Error('NATIVE_CLI_UNSUPPORTED');\n",
  };
  const hybridPkgFiles = {
    'dist/index.js':
      "const native = require('./native.js');\nexports.run = () => 'hybrid:' + native.compute();\nexports.pureHelper = () => 'orig-pure';\n",
    'dist/es/entry.js':
      "import { compute } from '../native.js';\nexport const run = () => 'esm-hybrid:' + compute();\nexport const pureTag = 'orig-esm-pure';\n",
    'dist/native.js': "throw new Error('NATIVE_HYBRID_UNSUPPORTED');\n",
  };

  if (layout === 'npm') {
    writePkg(
      vfs,
      '/project/node_modules/pkg-native',
      { name: 'pkg-native', version, main: 'lib/main.js', bin: { 'pkg-native': 'bin/cli.js' } },
      nativePkgFiles,
    );
    vfs.symlinkSync('../pkg-native/bin/cli.js', '/project/node_modules/.bin/pkg-native');
    writePkg(
      vfs,
      '/project/node_modules/@scope/pkg-hybrid',
      {
        name: '@scope/pkg-hybrid',
        version: '3.4.0',
        main: 'dist/index.js',
        exports: {
          '.': { import: './dist/es/entry.js', require: './dist/index.js' },
          './dist/*': './dist/*',
        },
      },
      hybridPkgFiles,
    );
  } else {
    writePkg(
      vfs,
      `/project/node_modules/.pnpm/pkg-native@${version}/node_modules/pkg-native`,
      { name: 'pkg-native', version, main: 'lib/main.js', bin: { 'pkg-native': 'bin/cli.js' } },
      nativePkgFiles,
    );
    vfs.symlinkSync(
      `.pnpm/pkg-native@${version}/node_modules/pkg-native`,
      '/project/node_modules/pkg-native',
    );
    vfs.symlinkSync(
      `../.pnpm/pkg-native@${version}/node_modules/pkg-native/bin/cli.js`,
      '/project/node_modules/.bin/pkg-native',
    );
    writePkg(
      vfs,
      '/project/node_modules/.pnpm/@scope+pkg-hybrid@3.4.0/node_modules/@scope/pkg-hybrid',
      {
        name: '@scope/pkg-hybrid',
        version: '3.4.0',
        main: 'dist/index.js',
        exports: {
          '.': { import: './dist/es/entry.js', require: './dist/index.js' },
          './dist/*': './dist/*',
        },
      },
      hybridPkgFiles,
    );
    vfs.mkdirSync('/project/node_modules/@scope', { recursive: true });
    vfs.symlinkSync(
      '../.pnpm/@scope+pkg-hybrid@3.4.0/node_modules/@scope/pkg-hybrid',
      '/project/node_modules/@scope/pkg-hybrid',
    );
  }

  // Real twin directories pre-populated on VFS
  const twinNativeRoot = `/.rifty/twins/pkg-native-wasm@${version}/node_modules/pkg-native-wasm`;
  writePkg(
    vfs,
    twinNativeRoot,
    { name: 'pkg-native-wasm', version, main: 'lib/main.js' },
    {
      'lib/main.js': `exports.kind = 'twin'; exports.version = ${JSON.stringify(version)}; exports.double = (n) => n * 2;\n`,
      'bin/cli.js': `exports.cli = 'twin-cli-' + ${JSON.stringify(version)};\n`,
    },
  );
  const twinHybridRoot =
    '/.rifty/twins/@scope+pkg-hybrid-wasm@3.4.0/node_modules/@scope/pkg-hybrid-wasm';
  writePkg(
    vfs,
    twinHybridRoot,
    { name: '@scope/pkg-hybrid-wasm', version: '3.4.0' },
    {
      'dist/native.js': "exports.compute = () => 'wasm-ok';\n",
    },
  );

  const twins = new Map<string, string>([
    [`pkg-native-wasm@${version}`, twinNativeRoot],
    ['@scope/pkg-hybrid-wasm@3.4.0', twinHybridRoot],
  ]);

  return {
    vfs,
    twinRootFor: (name, ver) => twins.get(`${name}@${ver}`) ?? null,
  };
}

afterEach(() => resetSyncMirror());

describe('generic load-time twin substitution hook', () => {
  for (const layout of ['npm', 'pnpm'] as const) {
    describe(`${layout} layout`, () => {
      it('redirects require, import, require.resolve, import.meta.resolve, createRequire, and relative ../native.js', async () => {
        const { vfs, twinRootFor } = createTrees(layout);
        setSyncMirror(vfs);
        const events: TwinRedirectEvent[] = [];
        const ensureCalls: string[] = [];
        const loader = createModuleLoader(vfs, {
          cwd: '/project',
          twinSubstitution: twins({
            catalogue: CATALOGUE,
            ensureTwin(pkg, ver) {
              ensureCalls.push(`${pkg}@${ver}`);
              return twinRootFor(pkg, ver);
            },
            onRedirect(event) {
              events.push(event);
            },
          }),
        });

        writeText(
          vfs,
          '/project/cjs-check.cjs',
          `
          const fs = require('node:fs');
          const { createRequire } = require('node:module');
          const nativePkg = require('pkg-native');
          const pure = require('pkg-native/lib/pure.js');
          const hybrid = require('@scope/pkg-hybrid');
          const cr = createRequire('/project/cjs-check.cjs');
          const resolvedNative = require.resolve('pkg-native');
          const resolvedHybridPkg = require.resolve('@scope/pkg-hybrid');
          const resolvedHybridNative = require.resolve('@scope/pkg-hybrid/dist/native.js');
          const src = fs.readFileSync(resolvedNative, 'utf8');
          const m = { exports: {} };
          new Function('exports', 'module', src)(m.exports, m);
          module.exports = {
            kind: nativePkg.kind,
            version: nativePkg.version,
            doubled: nativePkg.double(21),
            pure: pure.pure,
            pureId: require.resolve('pkg-native/lib/pure.js'),
            hybridRun: hybrid.run(),
            hybridPure: hybrid.pureHelper(),
            resolvedNative,
            crResolvedNative: cr.resolve('pkg-native'),
            resolvedHybridPkg,
            resolvedHybridNative,
            evalDoubled: m.exports.double(10),
          };
          `,
        );

        const cjs = loader.require('/project/cjs-check.cjs', '/project') as Record<string, unknown>;
        expect(cjs.kind).toBe('twin');
        expect(cjs.version).toBe('1.5.0');
        expect(cjs.doubled).toBe(42);
        expect(cjs.evalDoubled).toBe(20);
        expect(cjs.pure).toBe('from-original-tree');
        expect(String(cjs.pureId)).toContain('/project/node_modules/');
        expect(cjs.hybridRun).toBe('hybrid:wasm-ok');
        expect(cjs.hybridPure).toBe('orig-pure');
        expect(cjs.resolvedNative).toBe(
          '/.rifty/twins/pkg-native-wasm@1.5.0/node_modules/pkg-native-wasm/lib/main.js',
        );
        expect(cjs.crResolvedNative).toBe(cjs.resolvedNative);
        expect(String(cjs.resolvedHybridPkg)).toContain('/project/node_modules/');
        expect(cjs.resolvedHybridNative).toBe(
          '/.rifty/twins/@scope+pkg-hybrid-wasm@3.4.0/node_modules/@scope/pkg-hybrid-wasm/dist/native.js',
        );

        // ESM: static import of hybrid (whose dist/es/entry.js imports ../native.js) + import.meta.resolve
        writeText(
          vfs,
          '/project/esm-check.mjs',
          `
          import { run, pureTag } from '@scope/pkg-hybrid';
          import nativePkg from 'pkg-native';
          export const result = {
            esmHybridRun: run(),
            pureTag,
            nativeKind: nativePkg.kind,
            metaNative: import.meta.resolve('pkg-native'),
            metaHybridNative: import.meta.resolve('@scope/pkg-hybrid/dist/native.js'),
          };
          `,
        );
        const esm = (await loader.import('/project/esm-check.mjs', '/project')) as {
          result: Record<string, unknown>;
        };
        expect(esm.result.esmHybridRun).toBe('esm-hybrid:wasm-ok');
        expect(esm.result.pureTag).toBe('orig-esm-pure');
        expect(esm.result.nativeKind).toBe('twin');
        expect(esm.result.metaNative).toBe(
          'file:///.rifty/twins/pkg-native-wasm@1.5.0/node_modules/pkg-native-wasm/lib/main.js',
        );
        expect(esm.result.metaHybridNative).toBe(
          'file:///.rifty/twins/@scope+pkg-hybrid-wasm@3.4.0/node_modules/@scope/pkg-hybrid-wasm/dist/native.js',
        );

        // ensureTwin memoized per (twinPackageName, version) across CJS + ESM calls
        expect(ensureCalls).toEqual(['pkg-native-wasm@1.5.0', '@scope/pkg-hybrid-wasm@3.4.0']);
        // Every redirected event carries exact real-path source and twin target
        expect(events).toHaveLength(9);
        for (const ev of events) {
          if (layout === 'pnpm') expect(ev.from).toContain('/.pnpm/');
          expect(ev.to.startsWith('/.rifty/twins/')).toBe(true);
        }
      });

      it('matches owning package on real path through symlinks outside node_modules and .bin', () => {
        const { vfs, twinRootFor } = createTrees(layout);
        vfs.symlinkSync('/project/node_modules/pkg-native/lib/main.js', '/project/alias-entry.js');
        const events: TwinRedirectEvent[] = [];
        const loader = createModuleLoader(vfs, {
          cwd: '/project',
          twinSubstitution: twins({
            catalogue: CATALOGUE,
            ensureTwin: twinRootFor,
            onRedirect: (ev) => events.push(ev),
          }),
        });

        const viaAlias = loader.require('/project/alias-entry.js', '/project') as { kind: string };
        expect(viaAlias.kind).toBe('twin');

        const viaBin = loader.require('/project/node_modules/.bin/pkg-native', '/project') as {
          cli: string;
        };
        expect(viaBin.cli).toBe('twin-cli-1.5.0');
        expect(events.map((e) => e.packageName)).toEqual(['pkg-native', 'pkg-native']);
      });

      it('loads pure-JS files from the original tree untouched with exact redirect count', async () => {
        const { vfs, twinRootFor } = createTrees(layout);
        const events: TwinRedirectEvent[] = [];
        const loader = createModuleLoader(vfs, {
          cwd: '/project',
          twinSubstitution: twins({
            catalogue: CATALOGUE,
            ensureTwin: twinRootFor,
            onRedirect: (ev) => events.push(ev),
          }),
        });

        // Only pure-JS file → 0 redirects
        const pure = loader.require('pkg-native/lib/pure.js', '/project') as { pure: string };
        expect(pure.pure).toBe('from-original-tree');
        expect(events).toHaveLength(0);

        // Hybrid ESM entry loads dist/es/entry.js from original tree + redirects ../native.js ONCE
        const mod = (await loader.import('@scope/pkg-hybrid', '/project')) as {
          run: () => string;
          pureTag: string;
        };
        expect(mod.run()).toBe('esm-hybrid:wasm-ok');
        expect(mod.pureTag).toBe('orig-esm-pure');
        expect(events).toHaveLength(1);
        expect(events[0]?.packageName).toBe('@scope/pkg-hybrid');
      });
    });
  }

  it('refuses out-of-range versions loudly without falling through to native bytes', () => {
    for (const badVersion of ['1.1.9', '2.0.0', '2.0.0-alpha.1']) {
      const { vfs, twinRootFor } = createTrees('npm', badVersion);
      const loader = createModuleLoader(vfs, {
        cwd: '/project',
        twinSubstitution: twins({ catalogue: CATALOGUE, ensureTwin: twinRootFor }),
      });
      let caught: unknown;
      try {
        loader.require('pkg-native', '/project');
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(NotImplementedError);
      expect((caught as NotImplementedError).feature).toBe(
        `twin-catalogue.pkg-native@${badVersion}.range`,
      );
    }
  });

  it('refuses it as an import reads the names of a file that re-exports it', async () => {
    const { vfs, twinRootFor } = createTrees('npm', '1.1.9');
    vfs.loadFixture({
      '/project/optional.cjs':
        "try { module.exports = require('pkg-native'); } catch { exports.fallback = 1; }",
      '/project/static.mjs': "import value from './optional.cjs'; export { value };",
    });
    const loader = createModuleLoader(vfs, {
      cwd: '/project',
      twinSubstitution: twins({ catalogue: CATALOGUE, ensureTwin: twinRootFor }),
    });
    for (const file of ['static.mjs', 'static.mjs', 'optional.cjs', 'optional.cjs'])
      await expect(loader.import(`./${file}`, '/project/entry.mjs')).rejects.toMatchObject({
        feature: 'twin-catalogue.pkg-native@1.1.9.range',
      });
  });

  for (const hooked of [false, true])
    it(`a file that re-exports the package${hooked ? ', under hooks: as Node where not reached' : ''}`, async () => {
      const { vfs, twinRootFor } = createTrees('npm', '2.0.0');
      const files = {
        'hook.cjs': "require('node:module').registerHooks({ load: (u, c, next) => next(u, c) });",
        'unreached.cjs': "exports.own = 1;\nif (false) module.exports = require('pkg-native');",
        'reached.cjs': "module.exports = require('pkg-native');",
        'absent.cjs': "exports.own = 1;\nif (false) module.exports = require('./none.cjs');",
      };
      for (const [name, text] of Object.entries(files)) writeText(vfs, `/project/${name}`, text);
      const loader = createModuleLoader(vfs, {
        cwd: '/project',
        twinSubstitution: twins({ catalogue: CATALOGUE, ensureTwin: twinRootFor }),
      });
      if (hooked) loader.require('./hook.cjs');
      const own = expect.objectContaining({ own: 1 });
      const unreached = expect(loader.import('./unreached.cjs'));
      if (hooked) await unreached.resolves.toEqual(own);
      else await unreached.rejects.toBeInstanceOf(NotImplementedError);
      await expect(loader.import('./reached.cjs')).rejects.toBeInstanceOf(NotImplementedError);
      await expect(loader.import('./absent.cjs')).resolves.toEqual(own);
    });

  it('refuses absent twin loudly with missing-twin', () => {
    const { vfs } = createTrees('npm', '1.5.0');
    const loader = createModuleLoader(vfs, {
      cwd: '/project',
      twinSubstitution: twins({ catalogue: CATALOGUE, ensureTwin: () => null }),
    });
    let caught: unknown;
    try {
      loader.require('pkg-native', '/project');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(NotImplementedError);
    expect((caught as NotImplementedError).feature).toBe(
      'twin-catalogue.pkg-native@1.5.0.missing-twin',
    );
  });

  it('refuses twin lacking target file loudly with entry-drift', () => {
    const { vfs, twinRootFor } = createTrees('npm', '1.5.0');
    vfs.rmSync('/.rifty/twins/pkg-native-wasm@1.5.0/node_modules/pkg-native-wasm/lib/main.js', {
      force: true,
    });
    const loader = createModuleLoader(vfs, {
      cwd: '/project',
      twinSubstitution: twins({ catalogue: CATALOGUE, ensureTwin: twinRootFor }),
    });
    let caught: unknown;
    try {
      loader.require('pkg-native', '/project');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(NotImplementedError);
    expect((caught as NotImplementedError).feature).toBe(
      'twin-catalogue.pkg-native@1.5.0.entry-drift',
    );
  });

  it('leaves uncatalogued native packages failing identically to main', () => {
    const { vfs, twinRootFor } = createTrees('npm', '1.5.0');
    writePkg(
      vfs,
      '/project/node_modules/uncatalogued-addon',
      { name: 'uncatalogued-addon', version: '1.0.0', main: 'index.js' },
      {
        'index.js': "module.exports = require('./binding.node');\n",
        'binding.node': 'ELF-NATIVE',
      },
    );
    const baseLoader = createModuleLoader(vfs, { cwd: '/project' });
    const hookLoader = createModuleLoader(vfs, {
      cwd: '/project',
      twinSubstitution: twins({ catalogue: CATALOGUE, ensureTwin: twinRootFor }),
    });

    let baseErr: unknown;
    let hookErr: unknown;
    try {
      baseLoader.require('uncatalogued-addon', '/project');
    } catch (err) {
      baseErr = err;
    }
    try {
      hookLoader.require('uncatalogued-addon', '/project');
    } catch (err) {
      hookErr = err;
    }
    expect(baseErr).toBeInstanceOf(NotImplementedError);
    expect(hookErr).toBeInstanceOf(NotImplementedError);
    expect((hookErr as NotImplementedError).feature).toBe((baseErr as NotImplementedError).feature);
    expect((hookErr as Error).message).toBe((baseErr as Error).message);
  });

  it('clears memoized twin roots on loader.invalidate()', () => {
    const { vfs, twinRootFor } = createTrees('npm', '1.5.0');
    let calls = 0;
    const loader = createModuleLoader(vfs, {
      cwd: '/project',
      twinSubstitution: twins({
        catalogue: CATALOGUE,
        ensureTwin(pkg, ver) {
          calls += 1;
          return twinRootFor(pkg, ver);
        },
      }),
    });
    loader.require('pkg-native', '/project');
    expect(calls).toBe(1);
    loader.invalidate();
    loader.require('pkg-native', '/project');
    expect(calls).toBe(2);
  });
});

it('does not read a lazy catalogue for unrelated modules, even behind a type marker', () => {
  const { vfs, twinRootFor } = createTrees('npm');
  setSyncMirror(vfs);
  let reads = 0;
  const loader = createModuleLoader(vfs, {
    cwd: '/project',
    twinSubstitution: twins({
      get catalogue() {
        reads++;
        return CATALOGUE;
      },
      matches: (file) => file.endsWith('/lib/main.js'),
      ensureTwin: twinRootFor,
    }),
  });
  writeText(vfs, '/project/plain.cjs', 'module.exports = require("./nested/other.cjs")');
  writeText(vfs, '/project/nested/package.json', '{"type":"commonjs"}');
  writeText(vfs, '/project/nested/other.cjs', 'module.exports = 42');
  expect(loader.require('./plain.cjs')).toBe(42);
  expect(reads).toBe(0);
  expect(loader.resolver.resolve('pkg-native', { fromFile: '/project', esm: false }).id).toContain(
    '/lib/main.js',
  );
  expect(reads).toBe(1);
});

it('replaces only the CommonJS main through the standard hook factory', async () => {
  const vfs = new MemoryFsSync();
  writePkg(
    vfs,
    '/app',
    { name: 'app', version: '1.0.0' },
    {
      'install.js': 'module.exports = require("./dep.js");',
      'dep.js': 'module.exports = "original";',
    },
  );
  const seen: string[] = [];
  const loader = createModuleLoader(vfs, {
    cwd: '/app',
    twinSubstitution: twins({
      catalogue: [],
      ensureTwin: () => null,
      mainSource(fs, id, dir) {
        seen.push(`${id} ${dir}`);
        expect(fs.existsSync(id)).toBe(true);
        return 'module.exports = "replaced:" + require("./dep.js");';
      },
    }),
  });
  let main: { exports: unknown } | undefined;
  await importNodeMain(loader, '/app/install.js', '/app/install.js', (module) => {
    main = module;
  });
  expect(main?.exports).toBe('replaced:original');
  expect(seen).toEqual(['/app/install.js /app']);
});

it('replaces an ES module main, and no module it imports', async () => {
  const vfs = new MemoryFsSync();
  writePkg(
    vfs,
    '/app',
    { name: 'app', version: '1.0.0', type: 'module' },
    {
      'install.js': 'globalThis.ran = "original";',
      'main.js': 'import "./install.js";',
    },
  );
  const run = async (entry: string) => {
    const loader = createModuleLoader(vfs, {
      cwd: '/app',
      twinSubstitution: twins({
        catalogue: [],
        ensureTwin: () => null,
        mainSource: (_fs, id) =>
          id.endsWith('/install.js')
            ? 'globalThis.ran = "replaced " + import.meta.url;'
            : undefined,
      }),
    });
    await importNodeMain(loader, entry, entry, () => {});
    return (globalThis as { ran?: string }).ran;
  };
  expect(await run('/app/install.js')).toBe('replaced file:///app/install.js');
  expect(await run('/app/main.js')).toBe('original');
});

it('takes the twin of the version its project pins', () => {
  const vfs = new MemoryFsSync();
  const asked: string[] = [];
  writePkg(
    vfs,
    '/project/node_modules/pkg-native',
    { name: 'pkg-native', version: '1.4.0' },
    { 'lib/main.js': '' },
  );
  const twin = '/twins/pkg-twin';
  writePkg(
    vfs,
    twin,
    { name: 'pkg-twin', version: '1.2.3' },
    { 'lib/main.js': 'module.exports = "1.2.3"' },
  );
  const loader = createModuleLoader(vfs, {
    cwd: '/project',
    twinSubstitution: twins({
      catalogue: [
        {
          packageName: 'pkg-native',
          admittedRange: '^1.0.0',
          redirects: { 'lib/main.js': 'lib/main.js' },
          twin: { packageName: 'pkg-twin', version: 'pinned-by-project' },
        },
      ],
      versionOf: (name, version) =>
        name === 'pkg-native' && version === '1.4.0' ? '1.2.3' : version,
      ensureTwin: (name, version) => {
        asked.push(`${name}@${version}`);
        return twin;
      },
    }),
  });
  expect(loader.require('pkg-native/lib/main.js', '/project')).toBe('1.2.3');
  expect(asked).toEqual(['pkg-twin@1.2.3']);
});

const RESOLVES = 'resolve: (name, context, next) => next(name, context)';
const APPENDS =
  'load(url, context, next) { const { format, source } = next(url, context); return { format, source: source + " + 1" }; }';
it.each([
  ['a preload', [], RESOLVES, 'replaced'],
  ['an `--import`ed module', ['./hooks.js'], RESOLVES, 'replaced'],
  ['a preload, which change the text', [], APPENDS, 'replaced1'],
  ['an `--import`ed module, which change the text', ['./hooks.js'], APPENDS, 'replaced1'],
])('has the main override under the hooks of %s', async (_, imports, hook, exports) => {
  const vfs = new MemoryFsSync();
  writePkg(
    vfs,
    '/app',
    { name: 'app', version: '1.0.0' },
    {
      'install.js': 'module.exports = "original"',
      'hooks.js': `require('node:module').registerHooks({ ${hook} });`,
    },
  );
  const loader = createModuleLoader(vfs, {
    cwd: '/app',
    twinSubstitution: twins({
      catalogue: [],
      ensureTwin: () => null,
      mainSource: (_fs, id) =>
        id.endsWith('/install.js') ? 'module.exports = "replaced"' : undefined,
    }),
  });
  loader.require('/app/hooks.js', '/app');
  let main: { exports: unknown } | undefined;
  installNodeStartupOptions(new Map([['--import', imports]]));
  try {
    await importNodeMain(loader, '/app/install.js', '/app/install.js', (module) => {
      main = module;
    });
  } finally {
    installNodeStartupOptions(new Map());
  }
  expect(main?.exports).toBe(exports);
});

it('keeps the provider receiver and leaves a main that compiles another file alone', async () => {
  const vfs = new MemoryFsSync();
  writePkg(
    vfs,
    '/app',
    { name: 'app', version: '1.0.0' },
    {
      'install.js': 'module.exports = "original";',
      'main.js': `require.extensions['.js'](module, require.resolve('./install.js'));`,
    },
  );
  const options = {
    catalogue: [],
    ensureTwin: () => null,
    replacement: 'module.exports = "replaced";',
    mainSource(_fs: unknown, id: string) {
      return id.endsWith('/install.js') ? this.replacement : undefined;
    },
  };
  const run = async (entry: string) => {
    const loader = createModuleLoader(vfs, { cwd: '/app', twinSubstitution: twins(options) });
    let main: { exports: unknown } | undefined;
    await importNodeMain(loader, entry, entry, (module) => {
      main = module;
    });
    return main?.exports;
  };
  expect(await run('/app/install.js')).toBe('replaced');
  expect(await run('/app/main.js')).toBe('original');
});

it('decides the main override without reading guest module fields', async () => {
  const vfs = new MemoryFsSync();
  writePkg(
    vfs,
    '/app',
    { name: 'app', version: '1.0.0' },
    {
      'install.js': 'module.exports = "original";',
      'other.js': 'module.exports = "other ran";',
      'getter.js': `const other = require.resolve('./other.js');
Object.defineProperty(module, 'filename', { get() { throw Error('read filename'); } });
require.extensions['.js'](module, other);`,
      'assign.js': `const install = require.resolve('./install.js');
module.filename = install;
require.extensions['.js'](module, install);`,
    },
  );
  const run = async (entry: string) => {
    const loader = createModuleLoader(vfs, {
      cwd: '/app',
      twinSubstitution: twins({
        catalogue: [],
        ensureTwin: () => null,
        mainSource: (_fs, id) =>
          id.endsWith('/install.js') ? 'module.exports = "replaced";' : undefined,
      }),
    });
    let main: { exports: unknown } | undefined;
    await importNodeMain(loader, entry, entry, (module) => {
      main = module;
    });
    return main?.exports;
  };
  expect(await run('/app/getter.js')).toBe('other ran');
  expect(await run('/app/assign.js')).toBe('original');
});
