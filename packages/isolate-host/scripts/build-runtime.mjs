#!/usr/bin/env node
/**
 * Build the non-API artifacts the package loads (ADR-0557 §4, ADR-0568): `dist/child.js`
 * (Node ESM, isolated-vm external) and `dist/guest.js` — the export's bundle
 * `@riftydev/isolate-guest/guest.js`, copied byte for byte (ADR-0558), so the
 * host tarball stays self-contained, with the `dist/brotli.wasm` the child's bridge reads (ADR-0691);
 * `dist/codec.js`, rifty's MemoryFs and the
 * snapshot codec for the consumer realm; `dist/template-worker.js`, a template's decode thread
 * (it loads `dist/codec.js`).
 */
import { copyFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import {
  BUNDLE_INPUTS,
  LINK,
  metafileInputs,
  recordBundleInputs,
} from '../../../tools/publishing/third-party-notices.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const guest = createRequire(import.meta.url).resolve('@riftydev/isolate-guest/guest.js');
copyFileSync(guest, `${root}/dist/guest.js`);
// The copy keeps the guest build's input list (its notices travel with it).
const guestInputs = JSON.parse(readFileSync(join(dirname(guest), '..', BUNDLE_INPUTS), 'utf8'));
copyFileSync(join(dirname(guest), 'brotli.wasm'), `${root}/dist/brotli.wasm`);
recordBundleInputs(
  root,
  {
    [`${root}/dist/guest.js`]: guestInputs['dist/guest.js'],
    [`${root}/dist/brotli.wasm`]: guestInputs['dist/brotli.wasm'],
  },
  { reset: true },
);
const child = await build({
  absWorkingDir: root,
  entryPoints: ['src/child/main.ts'],
  outfile: 'dist/child.js',
  bundle: true,
  target: 'es2022',
  logLevel: 'warning',
  legalComments: 'none',
  metafile: true,
  platform: 'node',
  format: 'esm',
  external: ['isolated-vm'],
});
/**
 * io declares `"sideEffects": false`, yet a module esbuild wraps lazily (`primordials`) is
 * initialised by a call at its importer's top, which that flag lets esbuild drop: the codec's
 * loader analysis (runtime-js) reads `primordials` at load. The two entries it reads them by keep
 * their inits here. Not io's other entries: the root imports those by path too, without this, and the
 * import esbuild resolves first decides, so a build at random kept `errors.ts`, which defines a
 * global of the consumer's.
 */
const ioInits = {
  name: 'io-inits',
  setup(b) {
    b.onResolve({ filter: /^@riftydev\/io(\/internal)?$/ }, async (args) => {
      if (args.pluginData === ioInits) return undefined;
      const { path, errors } = await b.resolve(args.path, {
        kind: args.kind,
        importer: args.importer,
        resolveDir: args.resolveDir,
        pluginData: ioInits,
      });
      return errors.length > 0 ? { errors } : { path, sideEffects: true };
    });
  },
};
// The consumer realm's MemoryFs + snapshot codec (ADR-0568 §2), loaded by `src/sandbox.ts`.
const codec = await build({
  absWorkingDir: root,
  entryPoints: ['src/codec.ts'],
  outfile: 'dist/codec.js',
  bundle: true,
  target: 'es2022',
  logLevel: 'warning',
  legalComments: 'none',
  metafile: true,
  platform: 'node',
  format: 'esm',
  plugins: [ioInits],
  define: { RIFTY_REWRITES_ONLY: 'true' }, // io `util/async-context.ts`: no global of the consumer's
  footer: { js: LINK }, // licenses: dist/THIRD_PARTY_NOTICES.md (build:libs)
});
// A template's decode thread (`src/template.ts`): its own file, the codec loaded beside it.
const templateWorker = await build({
  absWorkingDir: root,
  entryPoints: ['src/template-worker.ts'],
  outfile: 'dist/template-worker.js',
  bundle: true,
  target: 'es2022',
  logLevel: 'warning',
  legalComments: 'none',
  metafile: true,
  platform: 'node',
  format: 'esm',
});
for (const r of [child, codec, templateWorker])
  recordBundleInputs(root, metafileInputs(r.metafile, root));
