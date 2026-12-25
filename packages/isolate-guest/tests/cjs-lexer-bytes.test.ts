/**
 * The guest bundle's cjs-module-lexer (`scripts/cjs-lexer-bytes.mjs`): its wasm decoded at load by
 * runtime-js's `decodeBase64` instead of the lexer's own `atob` path — the same bytes, the lexer's
 * one decode replaced exactly once or the build fails.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeBase64 } from '../../runtime-js/src/zlib-engine/wasm-bytes.ts';
import { withLexerBytes } from '../scripts/cjs-lexer-bytes.mjs';

// The package's `default` export is its `lexer.js`; the bundle takes `dist/lexer.mjs` beside it.
const lexerDir = dirname(
  createRequire(new URL('../../runtime-js/package.json', import.meta.url)).resolve(
    'cjs-module-lexer',
  ),
);
const LEXER = readFileSync(join(lexerDir, 'dist/lexer.mjs'), 'utf8');

describe('cjs-module-lexer wasm bytes in the guest bundle', () => {
  it("decodeBase64 gives the lexer's literal the bytes Node's base64 does, a valid module", () => {
    const literal = /function w\(\)\{const A="([A-Za-z0-9+/=]+)"/.exec(LEXER)?.[1];
    expect(literal).toBeDefined();
    const bytes = decodeBase64(literal as string);
    expect(Buffer.from(bytes)).toEqual(Buffer.from(literal as string, 'base64'));
    expect(WebAssembly.validate(bytes)).toBe(true);
  });

  it('replaces the decode once, and refuses a text without it or with two', () => {
    const out = withLexerBytes(LEXER);
    expect(out).toContain('return __riftyDecodeBase64(A)');
    expect(out).not.toContain('atob(');
    expect(() => withLexerBytes(LEXER.replace('atob(A)', 'atob(B)'))).toThrow(/found 0 times/);
    const decode =
      '"undefined"!=typeof Buffer?Buffer.from(A,"base64"):Uint8Array.from(atob(A),A=>A.charCodeAt(0))';
    expect(() => withLexerBytes(`${LEXER};${decode}`)).toThrow(/found 2 times/);
  });
});
