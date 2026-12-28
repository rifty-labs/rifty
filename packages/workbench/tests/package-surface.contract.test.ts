import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const EXPECTED_DEV_EXPORTS = {
  '.': './src/index.ts',
  './playground': './src/workbench/playground.ts',
  './owner-worker': './src/workers/workbench-owner-bootstrap.ts',
  './kernel-worker': './src/workers/kernel-worker-entry.ts',
  './node-worker': './src/workers/node-entry-bootstrap.ts',
  './dev-server-worker': './src/workers/dev-server-child-bootstrap.ts',
  './typescript-worker': './src/workers/ts-lsp-worker-entry.ts',
  './no-coi-toolchain-worker': './src/workers/no-coi-toolchain-worker.ts',
  // The no-COI parts a composition imports: internal, no public promise (ADR-0622 2026-12-28).
  './internal/no-coi/worker': './src/workers/no-coi-worker.ts',
  './internal/no-coi/owner': './src/workers/no-coi-owner-core.ts',
  './internal/no-coi/program': './src/workers/no-coi-program-core.ts',
  './internal/no-coi/shell': './src/workers/no-coi-project-shell.ts',
  './internal/no-coi/project-command': './src/workers/no-coi-project-command.ts',
  './internal/no-coi/npm-install': './src/workers/no-coi-toolchain-install.ts',
  './internal/no-coi/npm-install-claims': './src/workers/no-coi-install-claims.ts',
  './internal/no-coi/native-twins': './src/workers/no-coi-twin-preparation.ts',
  './internal/no-coi/native-twins-absent': './src/workers/no-coi-twin-preparation-absent.ts',
} as const;

const EXPECTED_PUBLISHED_EXPORTS = Object.fromEntries(
  Object.keys(EXPECTED_DEV_EXPORTS).map((subpath) => {
    const entry = subpath === '.' ? 'index' : subpath.slice(2);
    return [
      subpath,
      {
        types: `./dist/${entry}.d.ts`,
        import: `./dist/${entry}.js`,
      },
    ];
  }),
);

interface WorkbenchManifest {
  readonly name: string;
  readonly main: string;
  readonly module: string;
  readonly types: string;
  readonly sideEffects: readonly string[];
  readonly exports: Readonly<Record<string, string>>;
  readonly publishConfig: {
    readonly exports: Readonly<Record<string, { readonly types: string; readonly import: string }>>;
  };
}

async function readManifest(): Promise<WorkbenchManifest> {
  const source = await readFile(new URL('../package.json', import.meta.url), 'utf8');
  return JSON.parse(source) as WorkbenchManifest;
}

describe('@riftydev/workbench package surface', () => {
  it('publishes exactly the root, Playground companion, six worker entries and the no-COI parts', async () => {
    const manifest = await readManifest();

    expect(manifest.name).toBe('@riftydev/workbench');
    expect([manifest.main, manifest.module, manifest.types]).toEqual([
      './src/index.ts',
      './src/index.ts',
      './src/index.ts',
    ]);
    expect(manifest.exports).toEqual(EXPECTED_DEV_EXPORTS);
    expect(manifest.publishConfig.exports).toEqual(EXPECTED_PUBLISHED_EXPORTS);
    expect(manifest.sideEffects).toEqual([
      './src/workers/workbench-owner-bootstrap.ts',
      './src/workers/kernel-worker-entry.ts',
      './src/workers/node-entry-bootstrap.ts',
      './src/workers/dev-server-child-bootstrap.ts',
      './src/workers/ts-lsp-worker-entry.ts',
      './src/workers/no-coi-toolchain-worker.ts',
      './dist/owner-worker.js',
      './dist/kernel-worker.js',
      './dist/node-worker.js',
      './dist/dev-server-worker.js',
      './dist/typescript-worker.js',
      './dist/no-coi-toolchain-worker.js',
    ]);
  });

  it('does not expose source subpaths, nor internal ones but the no-COI parts', async () => {
    const manifest = await readManifest();
    const subpaths = [
      ...Object.keys(manifest.exports),
      ...Object.keys(manifest.publishConfig.exports),
    ];

    expect(subpaths.some((subpath) => subpath.startsWith('./src/'))).toBe(false);
    expect(
      subpaths.filter(
        (subpath) => subpath.includes('/internal') && !subpath.startsWith('./internal/no-coi/'),
      ),
    ).toEqual([]);
  });
});
