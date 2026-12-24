import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bakedOverrides, internalsShims } from './index.ts';
import { builtinShadowSubstitutionCatalog } from './internal/index.ts';

describe('shadow-registry', () => {
  it('bakedOverrides contains the bcrypt → bcryptjs entry', () => {
    expect(bakedOverrides.bcrypt).toBe('bcryptjs@3.0.3');
  });

  it('derives the exact esbuild registry twin without the legacy internal shim', () => {
    expect(bakedOverrides.esbuild).toBe('esbuild-wasm@0.28.0');
    expect(internalsShims['@esbuild/wasi-preview1']).toBeUndefined();
  });

  it('bakedOverrides replaces lightningcss with the WASM artifact', () => {
    expect(bakedOverrides.lightningcss).toBe('lightningcss-wasm@1.32.0');
  });

  it('bakedOverrides replaces exact sass-embedded with the exact pure Sass twin', () => {
    expect(bakedOverrides['sass-embedded']).toBe('sass@1.100.0');
  });

  it('derives default-tier registry redirects from the owner-decoded catalog', () => {
    const registryRedirects = Object.fromEntries(
      builtinShadowSubstitutionCatalog.recipes.flatMap((recipe) =>
        recipe.acquisition.kind === 'registry' && recipe.runtimeTier !== 'coi'
          ? [
              [
                recipe.trigger.name,
                `${recipe.acquisition.name}@${recipe.acquisition.version}`,
              ] as const,
            ]
          : [],
      ),
    );

    expect(bakedOverrides).toEqual({ bcrypt: 'bcryptjs@3.0.3', ...registryRedirects });
  });

  it('internalsShims are keyed by registry name with package-relative file paths', () => {
    expect(Object.keys(internalsShims).sort()).toEqual(['lightningcss-wasm', 'rollup']);
    for (const shim of Object.values(internalsShims)) {
      expect(shim.range.length).toBeGreaterThan(0);
      for (const rel of Object.keys(shim.files)) {
        // Relative, in-package paths only — the installer anchors them at the
        // resolved installPath (never a hardcoded /workspace root).
        expect(rel.startsWith('/')).toBe(false);
        expect(rel).not.toContain('..');
        expect(rel).not.toContain('node_modules');
      }
    }
  });

  it('keeps the install-only Sass recipe out of the internals-shim path', () => {
    expect(internalsShims.sass).toBeUndefined();
    expect(internalsShims['sass-embedded']).toBeUndefined();
  });

  // @rollup/wasm-node 4.0.0-4.1.1 has no hash, and rollup's ESM entry imports it by name.
  it('rollup shim links the ESM entry of a rollup whose wasm build has no xxhashBase64Url', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rollup-shim-'));
    const wasm = join(dir, 'node_modules/@rollup/wasm-node/dist');
    mkdirSync(wasm, { recursive: true });
    writeFileSync(join(dir, 'package.json'), '{}');
    writeFileSync(join(wasm, 'native.js'), 'exports.parse = () => 1;');
    writeFileSync(join(dir, 'native.js'), internalsShims.rollup!.files['dist/native.js']!);
    writeFileSync(
      join(dir, 'entry.mjs'),
      "import { parse, xxhashBase64Url } from './native.js';\nconsole.log(parse(), xxhashBase64Url);",
    );
    expect(execFileSync(process.execPath, [join(dir, 'entry.mjs')], { encoding: 'utf8' })).toBe(
      '1 undefined\n',
    );
    rmSync(dir, { recursive: true });
  });

  it('rollup shim is ONE mode-independent file delegating to the real WASM parser', () => {
    const rollup = internalsShims.rollup;
    expect(rollup?.range).toBe('^4.0.0 || ^5.0.0');
    const native = rollup?.files['dist/native.js'] ?? '';
    // Whole: rollup 5 imports a binding rollup 4 does not have (`parseAndWalk`).
    expect(native).toContain("module.exports = require('@rollup/wasm-node/dist/native.js');");
    // The dev empty-Program stub is gone (ADR-0188) — no fallback, no mode split.
    expect(native).not.toContain('emptyProgram');
  });

  it('rollup shim companion-pins @rollup/wasm-node in lockstep', () => {
    expect(internalsShims.rollup?.companions).toEqual(['@rollup/wasm-node']);
  });

  it('lightningcss alias shim delegates both entrypoints to lightningcss-wasm', () => {
    const shim = internalsShims['lightningcss-wasm'];
    expect(shim?.into).toBe('lightningcss');
    expect(shim?.files['package.json']).toContain('"lightningcss"');
    expect(shim?.files['index.mjs']).toContain("from 'lightningcss-wasm'");
    expect(shim?.files['index.cjs']).toContain("require('lightningcss-wasm')");
  });
});
