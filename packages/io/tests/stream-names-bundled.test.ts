import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { afterAll, expect, it } from 'vitest';

// Bundle the installer as well as io. Public class names survive both
// unminified deconfliction (Readable2) and the consumer's identifier mangling.
const entry = fileURLToPath(new URL('../../runtime-js/src/builtins/index.ts', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'io-stream-names-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function names(load: (id: string) => Record<string, object>) {
  const stream = load('stream');
  const fs = load('fs');
  const result: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of ['Readable', 'Writable', 'Duplex', 'Transform', 'PassThrough', 'Stream']) {
    const ctor = stream[key] as Record<string, object>;
    result[key] = Object.getOwnPropertyDescriptor(ctor, 'name');
    if (key === 'Readable' || key === 'Writable') {
      const state = `${key}State`;
      result[state] = Object.getOwnPropertyDescriptor(ctor[state] as object, 'name');
    }
  }
  for (const key of ['ReadStream', 'WriteStream', 'FileReadStream', 'FileWriteStream']) {
    result[key] = Object.getOwnPropertyDescriptor(fs[key] as object, 'name');
  }
  return result;
}

const oracle = names(createRequire(import.meta.url));
for (const [label, options] of [
  ['plain', {}],
  ['minified', { minify: true }],
  ['keepNames', { minify: true, keepNames: true }],
] as const) {
  it(`installed stream constructor names and descriptors equal Node after bundling (${label})`, async () => {
    // Under node_modules: Node loads it (trap vitest-built-mjs-blocks-main).
    const outfile = join(dir, 'node_modules', `${label}.mjs`);
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'chrome108',
      ...options,
    });
    const { loadBuiltin } = await import(pathToFileURL(outfile).href);
    expect(names(loadBuiltin)).toEqual(oracle);
  });
}
