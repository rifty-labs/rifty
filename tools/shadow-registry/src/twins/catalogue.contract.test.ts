import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TWIN_CATALOGUE } from './index.ts';

describe('@riftydev/shadow-registry/twins catalogue contract', () => {
  it('ships exactly the five verified redirect entries with no unused fields', () => {
    expect(TWIN_CATALOGUE.map((entry) => entry.packageName)).toEqual([
      'esbuild',
      'rollup',
      'lightningcss',
      'typescript',
      'pnpm',
    ]);

    for (const entry of TWIN_CATALOGUE) {
      expect(Object.keys(entry).sort()).toEqual([
        'admittedRange',
        'packageName',
        'redirects',
        'twin',
      ]);
      expect(Object.keys(entry.twin).sort()).toEqual(['packageName', 'version']);
      expect(entry.twin.version).toBe(
        entry.packageName === 'pnpm' ? 'pinned-by-project' : 'same-as-trigger',
      );
      expect(Object.keys(entry.redirects).length).toBeGreaterThan(0);
    }

    const byName = new Map(TWIN_CATALOGUE.map((entry) => [entry.packageName, entry]));
    expect(byName.get('esbuild')).toEqual({
      packageName: 'esbuild',
      admittedRange: '>=0.21.5 <0.29.0',
      redirects: {
        'lib/main.js': 'lib/main.js',
        'bin/esbuild': 'bin/esbuild',
      },
      twin: { packageName: 'esbuild-wasm', version: 'same-as-trigger' },
    });
    expect(byName.get('rollup')).toEqual({
      packageName: 'rollup',
      admittedRange: '^4.2.0 || ^5.0.0',
      redirects: {
        'dist/native.js': 'dist/native.js',
      },
      twin: { packageName: '@rollup/wasm-node', version: 'same-as-trigger' },
    });
    expect(byName.get('lightningcss')).toEqual({
      packageName: 'lightningcss',
      admittedRange: '^1.23.0',
      redirects: {
        'node/index.js': 'wasm-node.cjs',
        'node/index.mjs': 'wasm-node.mjs',
      },
      twin: { packageName: 'lightningcss-wasm', version: 'same-as-trigger' },
    });
    expect(byName.get('typescript')).toEqual({
      packageName: 'typescript',
      admittedRange: '^7.1.2',
      redirects: { 'lib/tsc.js': 'dist/index.js' },
      twin: { packageName: '@typescript/typescript-wasip1-wasm', version: 'same-as-trigger' },
    });
    expect(byName.get('pnpm')).toEqual({
      packageName: 'pnpm',
      admittedRange: '>=12.9.1 <13',
      redirects: { 'bin/pnpm.mjs': 'dist/pnpm.mjs' },
      twin: { packageName: '@pnpm/wasm', version: 'pinned-by-project' },
    });
  });

  it('imports nothing from shadow-registry runtime', () => {
    for (const file of ['index.ts', 'schema.ts', 'catalogue.ts']) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
      expect(source).not.toMatch(/\.\.\/runtime/);
    }
  });
});
