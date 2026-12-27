// zstd: every member, after Node's own option validation. No engine in rifty: a named gap (backlog
// runtime-js/zlib-zstd), pinned whole by the test; Node compresses.
const zlib = require('node:zlib');
const { err, sha } = require('./lib.js');

const show = (v) => (Buffer.isBuffer(v) ? sha(v) : typeof v);
const calls = {
  zstdCompressSync: () => zlib.zstdCompressSync('x'),
  zstdDecompressSync: () => zlib.zstdDecompressSync(Buffer.alloc(4)),
  createZstdCompress: () => zlib.createZstdCompress(),
  createZstdDecompress: () => zlib.createZstdDecompress(),
  'new ZstdDecompress': () => new zlib.ZstdDecompress(),
  'zstdCompress invalid param': () => zlib.zstdCompressSync('x', { params: { 9999: 1 } }),
};
for (const [name, f] of Object.entries(calls)) {
  try {
    console.log(name, 'ok', show(f()));
  } catch (e) {
    console.log(name, 'threw', err(e), e.feature ?? '');
  }
}
try {
  zlib.zstdCompress('x', (e, v) => console.log('zstdCompress callback', e ? err(e) : sha(v)));
} catch (e) {
  console.log('zstdCompress threw', err(e));
}
