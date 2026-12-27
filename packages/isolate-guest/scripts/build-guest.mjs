#!/usr/bin/env node
/**
 * Build the guest bundle `dist/guest.js` (ADR-0558): one IIFE — Web shim +
 * rifty runtime from workspace source + guest entry — that an embedder
 * evaluates as a classic script inside its V8 isolate. Beside it `dist/brotli.wasm`, which the bridge
 * (`dist/index.js`) serves the guest (ADR-0691).
 */
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import {
  LINK,
  metafileInputs,
  recordBundleInputs,
} from '../../../tools/publishing/third-party-notices.mjs';
import { asciiComments } from './ascii-comments.mjs';
import { cjsLexerBytes } from './cjs-lexer-bytes.mjs';
import { HELD_FILES, nodeStreamCore, withStreamCore } from './node-stream-core.mjs';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const result = await build({
  absWorkingDir: cwd,
  entryPoints: ['src/guest/entry.ts'],
  // Runtime modules capture timers/codecs at load: the shim evaluates first,
  // whatever the entry's (formatter-sorted) import order.
  inject: ['src/guest/web-shim.ts'],
  plugins: [nodeStreamCore, cjsLexerBytes],
  outfile: 'dist/guest.js',
  bundle: true,
  target: 'es2022',
  logLevel: 'warning',
  legalComments: 'none',
  footer: { js: LINK }, // licenses: dist/THIRD_PARTY_NOTICES.md (build:libs)
  metafile: true,
  platform: 'browser',
  format: 'iife',
  // The QuickJS vm engine's emscripten loader imports node:module lazily; in
  // the isolate that import rejects ("Not supported") — node:vm is a ceiling here.
  external: ['node:module'],
});
// One byte a character in every isolate that holds it.
const outfile = `${cwd}dist/guest.js`;
writeFileSync(outfile, asciiComments(withStreamCore(readFileSync(outfile, 'utf8'))));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const held = HELD_FILES.map((file) => relative(root, file));
const inputs = metafileInputs(result.metafile, cwd);
for (const list of Object.values(inputs)) list.push(...held);
const brotli = 'packages/runtime-js/src/zlib-engine/generated/brotli.wasm';
copyFileSync(`${root}${brotli}`, `${cwd}dist/brotli.wasm`);
inputs[relative(root, `${cwd}dist/brotli.wasm`)] = [brotli];
recordBundleInputs(cwd, inputs, { reset: true });
