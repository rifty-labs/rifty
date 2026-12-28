import { cp, mkdir, realpath, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// dist/index.js in npm, src/index.ts in the workspace.
const source = new URL('../dist/assets/', import.meta.resolve('@riftydev/workbench'));
const output = new URL('./build/public/', import.meta.url);
const assets = new URL('rifty', output);

// Replace only the example's generated chunks. Never clean through a symlink.
await mkdir(assets, { recursive: true });
if ((await realpath(assets)) !== fileURLToPath(assets)) {
  throw new Error('Expected a local build/public/rifty directory');
}
await rm(assets, { recursive: true });
await cp(source, assets, { recursive: true });
await cp(new URL('sw.js', source), new URL('sw.js', output));
