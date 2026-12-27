#!/usr/bin/env node
/**
 * Every Brotli case of `packages/runtime-js/tests/zlib-engine/brotli-cases.ts`: rifty's node:zlib over
 * the committed brotli.wasm against this Node's, which must be the pinned one. After a new
 * `generate-zlib-wasm.mjs` build; CI runs a sample (`brotli.test.ts`). About a minute on 8 cores.
 * usage: node tools/publishing/brotli-matrix.mjs [shards]
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const runtime = new URL('../../packages/runtime-js/', import.meta.url);
const [shard, shards] = (process.argv[2] ?? '').split('/').map(Number);

if (shards === undefined) {
  const { node } = JSON.parse(
    readFileSync(new URL('src/zlib-engine/generated/sources.json', runtime), 'utf8'),
  );
  if (process.version !== node.version)
    throw new Error(`run it with Node ${node.version}, not ${process.version}`);
  const n = shard || Math.min(8, availableParallelism());
  const tsx = pathToFileURL(createRequire(new URL('package.json', runtime)).resolve('tsx')).href;
  const codes = await Promise.all(
    Array.from({ length: n }, (_, i) => {
      const args = ['--import', tsx, fileURLToPath(import.meta.url), `${i}/${n}`];
      const child = spawn(process.execPath, args, { stdio: 'inherit' });
      return new Promise((done) => child.on('exit', done));
    }),
  );
  process.exitCode = codes.every((code) => code === 0) ? 0 : 1;
} else {
  const native = process.getBuiltinModule('node:zlib');
  const { brotliCases } = await import(new URL('tests/zlib-engine/brotli-cases.ts', runtime).href);
  const { loadBuiltin } = await import(new URL('src/builtins/index.ts', runtime).href);
  const rifty = loadBuiltin('zlib');
  let ran = 0;
  let different = 0;
  for (const [i, { name, run }] of brotliCases(native).entries()) {
    if (i % shards !== shard) continue;
    ran++;
    const [expected, actual] = [await run(native), await run(rifty)];
    if (expected === actual) continue;
    different++;
    console.log(`${name}\n  node:  ${expected}\n  rifty: ${actual}`);
  }
  console.log(`shard ${shard}: ${ran} cases, ${different} different`);
  process.exitCode = different === 0 ? 0 : 1;
}
