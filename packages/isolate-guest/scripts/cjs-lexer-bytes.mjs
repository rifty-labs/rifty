/**
 * The guest build's cjs-module-lexer: its wasm bytes decoded by runtime-js's base64 decoder (the one
 * zlib.wasm and ada.wasm take), not by the lexer's `Uint8Array.from(atob(…), …)` over the shim's
 * JS `atob` — the bundle's largest load-time cost (≈5 ms of every isolate's top-level run). Same
 * bytes, same module; the lexer is initialised at load as before. A text not met once fails the build.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DECODER = fileURLToPath(
  new URL('../../runtime-js/src/zlib-engine/wasm-bytes.ts', import.meta.url),
);
/** The lexer's own decode (cjs-module-lexer 2.2.0 `dist/lexer.mjs`, after `return`): no `Buffer` at load, so `atob`. */
const DECODE =
  '"undefined"!=typeof Buffer?Buffer.from(A,"base64"):Uint8Array.from(atob(A),A=>A.charCodeAt(0))';

/** `text` with the decode replaced; throws unless it is there once. */
export function withLexerBytes(text) {
  const parts = text.split(DECODE);
  if (parts.length !== 2)
    throw new Error(`guest bundle: cjs-module-lexer decode found ${parts.length - 1} times`);
  return `import { decodeBase64 as __riftyDecodeBase64 } from ${JSON.stringify(DECODER)};\n${parts.join(' __riftyDecodeBase64(A)')}`;
}

export const cjsLexerBytes = {
  name: 'cjs-lexer-bytes',
  setup(build) {
    let reached = false;
    build.onStart(() => {
      reached = false;
    });
    build.onLoad({ filter: /[\\/]cjs-module-lexer[\\/]dist[\\/]lexer\.mjs$/ }, ({ path }) => {
      reached = true;
      return { contents: withLexerBytes(readFileSync(path, 'utf8')), loader: 'js' };
    });
    build.onEnd(({ errors }) => {
      if (errors.length === 0 && !reached)
        throw new Error('guest bundle: cjs-module-lexer was not met');
    });
  },
};
