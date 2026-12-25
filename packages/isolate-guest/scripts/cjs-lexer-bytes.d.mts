import type { Plugin } from 'esbuild';

/** The lexer's wasm decode through runtime-js's base64 decoder; the build fails when it is not met once. */
export const cjsLexerBytes: Plugin;
/** cjs-module-lexer's `dist/lexer.mjs` with that decode; throws unless its text is there once. */
export function withLexerBytes(text: string): string;
