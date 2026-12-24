import { describe, expect, it } from 'vitest';
import { internalsShims } from './index.ts';

describe('shadow-registry', () => {
  it('internalsShims are keyed by installed trigger with package-relative file paths', () => {
    expect(Object.keys(internalsShims).sort()).toEqual(['bcrypt', 'rollup']);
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

  it('rollup shim is ONE mode-independent file delegating to the real WASM parser', () => {
    const rollup = internalsShims.rollup;
    expect(rollup?.range).toBe('^4.0.0');
    const native = rollup?.files['dist/native.js'] ?? '';
    expect(native).toContain("require('@rollup/wasm-node/dist/native.js')");
    expect(native).toContain('exports.parse = native.parse');
    expect(native).toContain('exports.parseAsync = native.parseAsync');
    expect(native).toContain('exports.xxhashBase64Url = native.xxhashBase64Url');
    expect(native).toContain('exports.xxhashBase36 = native.xxhashBase36');
    expect(native).toContain('exports.xxhashBase16 = native.xxhashBase16');
    // The dev empty-Program stub is gone (ADR-0188) — no fallback, no mode split.
    expect(native).not.toContain('emptyProgram');
  });

  it('rollup shim companion-pins @rollup/wasm-node in lockstep', () => {
    expect(internalsShims.rollup?.companions).toEqual({ '@rollup/wasm-node': '$version' });
  });

  it('bcrypt shim replaces its one file over the pinned bcryptjs', () => {
    expect(internalsShims.bcrypt?.companions).toEqual({ bcryptjs: '3.0.3' });
    expect(internalsShims.bcrypt?.files['bcrypt.js']).toContain("require('bcryptjs')");
  });
});
