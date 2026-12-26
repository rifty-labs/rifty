import type { ParityCase } from '../../src/types.ts';

export default {
  patchesSharedRealm: true,
  setup: { files: { f: 'abcdef' } },
  code: `
const fs = require('node:fs');
const fd = fs.openSync('f', 'r');
const out = Buffer.alloc(10, 46);
const views = [
  new Uint8Array(0),
  new DataView(out.buffer, out.byteOffset + 1, 3),
  new Uint16Array(out.buffer, out.byteOffset + 2, 3),
];
for (const pos of [2, -1, null, 5]) {
  out.fill(46);
  console.log(pos, fs.readvSync(fd, views, pos), String(out));
}
const proto = Uint8Array.prototype;
let calls = 0;
for (const key of ['set', 'subarray']) {
  const original = proto[key];
  proto[key] = function (...args) { calls++; return original.apply(this, args); };
}
let n;
try { n = fs.readvSync(fd, views, 0); }
finally { delete proto.set; delete proto.subarray; }
console.log('copies visible to JS', calls, n, String(out));
// A zero-length view. Empty lists diverge separately (backlog runtime-js/fs-js-layer-from-node-sources).
console.log('zero', fs.readvSync(fd, [views[0]]));
fs.closeSync(fd);
try { fs.readvSync(fd, views); } catch (e) { console.log(e.code, e.syscall, String(out)); }
`,
} satisfies ParityCase;
