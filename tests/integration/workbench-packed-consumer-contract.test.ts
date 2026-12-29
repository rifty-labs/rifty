import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostBuiltinAliases } from '../../tools/publishing/workbench-asset-builtins.mjs';
import { killTypeChecks, typeCheckInChild } from './typescript-diagnostics.mjs';
import {
  assertExactFirstPartyImports,
  declaredValuesMissing,
} from './workbench-packed-consumer-package-contract.mjs';
import { installedPackagePackPlan } from './workbench-packed-consumer-package-manager.mjs';
import { createResourceCleanup } from './workbench-packed-consumer-resource-cleanup.mjs';

const integrationRoot = dirname(fileURLToPath(import.meta.url));
const fixtureRoot = resolve(integrationRoot, 'fixtures/workbench-vite-consumer');
const fixtureTsconfig = resolve(fixtureRoot, 'tsconfig.json');
const fixtureMain = resolve(fixtureRoot, 'src/main.ts');
const quickjsHostWrappers = [
  resolve(integrationRoot, '../../tools/publishing/workbench-kernel-asset.ts'),
  resolve(integrationRoot, '../../apps/playground/src/workers/quickjs-kernel-worker-host.ts'),
];
const parityKernelWorker = resolve(
  integrationRoot,
  '../../tools/node-parity-runner/src/worker-env-kernel-worker.ts',
);
const runtimeJsManifest = JSON.parse(
  ts.sys.readFile(resolve(integrationRoot, '../../packages/runtime-js/package.json')) ?? '',
);

const EXPECTED_RUNTIME_JS_PUBLISHED_SUBPATHS = [
  '.',
  './internal',
  // The internal seam's other files: from one `./internal` a worker that leaves a group out would
  // still carry it (ADR-0616).
  './internal/builtins/base',
  './internal/builtins/child-process',
  './internal/builtins/node-test',
  './internal/builtins/readline',
  './internal/builtins/vm',
  './internal/builtins/wasi',
  './internal/builtins/web-streams',
  './internal/builtins/worker-threads',
  './internal/builtins/worker-threads-no-coi',
  './internal/builtins/zlib',
  './internal/runtime-worker',
  './internal/runtime-worker-boot',
  // Workbench loads the hook without splitting another startup chunk via ./loader or importing it in the isolate resolver.
  './internal/twin-substitution',
  './internal/worker-realm',
  './worker',
  './install-process',
  './ipc/exec-sync-handler',
  './loader',
  './node-crypto.wasm',
  './http-parser.wasm',
  './zlib.wasm',
  './brotli.wasm',
  './amaro.wasm',
  './node-assert.js',
  './node-comparisons.js',
  './node-domain.js',
  './node-members.js',
  './node-sockets.js',
  './node-websocket.js',
  './node-glob.js',
  './node-test.js',
  './vm-engine.js',
  './module-hooks.js',
  './parcel-watcher.js',
  './fs-cp.js',
  './watch-mode.js',
  './node-options.js',
  './node-source-map.js',
  './env/capabilities',
  './builtins',
  './builtins/fs-watch',
  './builtins/process',
  './builtins/timers',
  './builtins/buffer',
  './builtins/console',
  './builtins/module',
  './builtins/child_process',
  './builtins/node-entry',
  './builtins/node-entry-url',
  './builtins/process-identity',
  './builtins/os',
  './builtins/path',
  './builtins/perf_hooks',
  './builtins/fs',
] as const;

const workbenchRoot = resolve(integrationRoot, '../../packages/workbench');

/**
 * `init` is posted at spawn. An await in the worker's graph before the kernel listener loses it; one
 * after the listener runs it before the Node pre-entry hook is set.
 */
async function topLevelAwaits(entry: string): Promise<readonly string[]> {
  // An IIFE cannot hold a top-level await: esbuild names each one in the graph.
  const { errors } = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    logLevel: 'silent',
    nodePaths: [resolve(workbenchRoot, 'node_modules')],
    alias: {
      '@riftydev/workbench/kernel-worker': createRequire(
        resolve(workbenchRoot, 'package.json'),
      ).resolve('@riftydev/workbench/kernel-worker'),
    },
    external: ['node:*', '*?url'],
  }).catch((failure: { errors: { text: string; location: { file: string } | null }[] }) => failure);
  return errors.map(({ text, location }) => `${location?.file}: ${text}`);
}

function readFixtureTypeScriptConfig(): ts.ParsedCommandLine {
  const config = ts.readConfigFile(fixtureTsconfig, ts.sys.readFile);
  if (config.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  }
  return ts.parseJsonConfigFileContent(config.config, ts.sys, fixtureRoot);
}

interface ModuleImport {
  readonly specifier: string;
  readonly isStatic: boolean;
  readonly named: readonly string[];
}

function moduleImports(file: string): readonly ModuleImport[] {
  const source = ts.sys.readFile(file);
  if (source === undefined) throw new Error(`Missing TypeScript source: ${file}`);
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const imports: ModuleImport[] = [];
  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const namedBindings = node.importClause?.namedBindings;
      imports.push({
        specifier: node.moduleSpecifier.text,
        isStatic: true,
        named:
          namedBindings !== undefined && ts.isNamedImports(namedBindings)
            ? namedBindings.elements.map(
                (element) => element.propertyName?.text ?? element.name.text,
              )
            : [],
      });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      imports.push({ specifier: node.arguments[0].text, isStatic: false, named: [] });
    }
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  return imports;
}

describe('packed Workbench resource cleanup', () => {
  it('drains resources once in reverse ownership order', async () => {
    const order: string[] = [];
    const resources = createResourceCleanup({
      exit: vi.fn(),
      reportError: vi.fn(),
    });
    resources.register(async () => {
      order.push('first');
    });
    resources.register(async () => {
      order.push('second');
    });

    await resources.cleanup();
    await resources.cleanup();

    expect(order).toEqual(['second', 'first']);
  });

  it('finishes cleanup before exiting for a terminating signal', async () => {
    const order: string[] = [];
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const exit = vi.fn((code: number) => {
      order.push(`exit:${code}`);
    });
    const resources = createResourceCleanup({ exit, reportError: vi.fn() });
    resources.register(async () => {
      order.push('cleanup:start');
      await blocked;
      order.push('cleanup:end');
    });

    const handled = resources.handleSignal('SIGTERM');
    await Promise.resolve();
    expect(order).toEqual(['cleanup:start']);

    release();
    await handled;

    expect(order).toEqual(['cleanup:start', 'cleanup:end', 'exit:143']);
    expect(exit).toHaveBeenCalledOnce();
  });
});

describe('packed Workbench consumer TypeScript contract', () => {
  afterEach(killTypeChecks);

  it('installs the kernel listener before either host wrapper can yield', async () => {
    for (const wrapper of quickjsHostWrappers) {
      const imports = moduleImports(wrapper);
      expect(
        imports.filter(({ specifier }) => specifier === '@riftydev/workbench/kernel-worker'),
      ).toEqual([{ specifier: '@riftydev/workbench/kernel-worker', isStatic: true, named: [] }]);
      expect(
        imports
          .filter(
            ({ specifier, isStatic }) =>
              isStatic && specifier === '@riftydev/runtime-js/internal/worker-realm',
          )
          .flatMap(({ named }) => named),
      ).toContain('QUICKJS_WASM_URL_ENV');
      expect(
        imports.some(({ specifier }) => specifier === '@riftydev/runtime-js/quickjs-host'),
      ).toBe(false);
      expect(await topLevelAwaits(wrapper)).toEqual([]);
    }
    const parityInstallerImports = moduleImports(parityKernelWorker)
      .filter(({ specifier }) => specifier === '@riftydev/runtime-js/install-process')
      .flatMap(({ named }) => named);
    expect(parityInstallerImports).toEqual(
      expect.arrayContaining(['QUICKJS_WASM_URL_ENV', 'installNodeRuntime']),
    );
  }, 60_000);

  it('skips known dependency declaration internals but typechecks consumer source', () => {
    const config = readFixtureTypeScriptConfig();

    expect(config.options.skipLibCheck).toBe(true);
    expect(config.options.noCheck).not.toBe(true);
    expect(config.fileNames).toContain(fixtureMain);
  });

  // physical: in-process ≤ 28.7 s on EPYC 7763 (CI, 32 jobs 2026-12-05/07; 20.1 s in 13 since
  // #631's shard plan), the child adds ≈ 10 % (locally 10.4 → 11.5 s): ≈ 31.5 s, margin 2.2×. In a
  // child process (typescript-diagnostics.mjs), so this bound can fire.
  it('reports a deliberate consumer source type error', async () => {
    const config = readFixtureTypeScriptConfig();
    const diagnostics = await typeCheckInChild({
      rootNames: config.fileNames,
      options: config.options,
      sources: {
        [fixtureMain]: `${ts.sys.readFile(fixtureMain)}\nconst packedConsumerTypeError: string = 42;\n`,
      },
    });

    expect(
      diagnostics.some(
        (diagnostic) => diagnostic.code === 2322 && resolve(diagnostic.file ?? '') === fixtureMain,
      ),
    ).toBe(true);
  }, 70_000);

  it('maps host builtins only through published runtime-js subpaths', () => {
    expect(Object.keys(hostBuiltinAliases).sort()).toEqual(['fs', 'os', 'path', 'perf_hooks']);
    for (const target of Object.values(hostBuiltinAliases)) {
      expect(target).toMatch(/^@riftydev\/runtime-js\/builtins\/[^/]+$/u);
      const subpath = `.${target.slice('@riftydev/runtime-js'.length)}`;
      expect(runtimeJsManifest.publishConfig.exports[subpath].import).toMatch(/^\.\/dist\//u);
    }
  });

  it('publishes exactly the existing runtime surface plus the internal seams', () => {
    expect(Object.keys(runtimeJsManifest.publishConfig.exports).sort()).toEqual(
      [...EXPECTED_RUNTIME_JS_PUBLISHED_SUBPATHS].sort(),
    );
  });
});

describe('packed Workbench first-party package contract', () => {
  it('names a value the published types declare and the JS lacks, not a type-only export', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'declared-values-'));
    try {
      const entry = { types: resolve(dir, 'entry.d.ts'), js: resolve(dir, 'entry.js') };
      writeFileSync(
        resolve(dir, 'parts.d.ts'),
        'export declare class Widget {}\nexport declare function run(): void;\nexport declare const there: 1;\n',
      );
      writeFileSync(
        entry.types,
        "export { run, there, type Widget } from './parts.js';\nexport type { run as Run } from './parts.js';\n",
      );
      writeFileSync(entry.js, 'export const there = 1;\n');
      expect(declaredValuesMissing([entry])).toEqual([`${entry.types}: run`]);
      const gone = resolve(dir, 'gone.d.ts');
      expect(declaredValuesMissing([{ ...entry, types: gone }])).toEqual([
        `${gone}: no such module`,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accepts only an exact declared-to-emitted import set', () => {
    expect(() =>
      assertExactFirstPartyImports(
        new Set(['@riftydev/io', '@riftydev/vfs']),
        new Set(['@riftydev/vfs', '@riftydev/io']),
      ),
    ).not.toThrow();
  });

  it('rejects both bundled declarations and undeclared emitted imports', () => {
    expect(() =>
      assertExactFirstPartyImports(
        new Set(['@riftydev/io', '@riftydev/vfs']),
        new Set(['@riftydev/io', '@riftydev/kernel']),
      ),
    ).toThrow(
      'missing external imports: @riftydev/vfs; undeclared external imports: @riftydev/kernel',
    );
  });
});

describe('packed Workbench host package-manager contract', () => {
  it('materializes installed packages outside the pnpm store before npm pack', () => {
    expect(
      installedPackagePackPlan('/installed/package', '/staging/package', '/tarballs', '/npm-cache'),
    ).toEqual({
      copy: {
        source: '/installed/package',
        destination: '/staging/package',
        options: {
          recursive: true,
          dereference: true,
        },
      },
      command: {
        command: 'npm',
        args: ['pack', '--loglevel=verbose', '--ignore-scripts', '--pack-destination', '/tarballs'],
        options: {
          cwd: '/staging/package',
          timeoutMs: 120_000,
          env: {
            npm_config_cache: '/npm-cache',
            npm_config_offline: 'true',
          },
        },
      },
    });
  });
});
