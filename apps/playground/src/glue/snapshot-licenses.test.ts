import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';

const snapshots = new URL('../../public/snapshots/', import.meta.url);

it('the MPL text beside the vite8 snapshot names the lightningcss-wasm the snapshot holds', () => {
  const snapshot = gunzipSync(readFileSync(new URL('vite8-node-modules.json.gz', snapshots)));
  const lockfile = JSON.parse(JSON.parse(snapshot.toString('utf8')).lockfile);
  const held = Object.entries<{ version: string }>(lockfile.packages)
    .filter(([path]) => path.endsWith('node_modules/lightningcss-wasm'))
    .map(([, { version }]) => version);
  const notice = readFileSync(new URL('vite8-node-modules.LICENSE.txt', snapshots), 'utf8');
  expect(notice.match(/lightningcss-wasm@([\d.]+)/u)?.slice(1)).toEqual(held);
  expect(notice).toContain('Mozilla Public License Version 2.0');
});
