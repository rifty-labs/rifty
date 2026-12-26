import { WASI_POLL_JS } from '../../../tools/node-parity-runner/cases/wasi/poll-guest.ts';

// A publisher replaces the current bundle and immediately reuses the staging path.
// The writer keeps both files open across the swap. A trailer spans two RPC frames.
export const publish = `
  const fs = require('node:fs');
  fs.renameSync('bundle.tmp', 'bundle');
  fs.writeFileSync('bundle.tmp', 'next build');
`;
export const build = `${WASI_POLL_JS}
  const fs = require('node:fs');
  const { spawn } = require('node:child_process');
  const check = rc => { if (rc !== 0) throw Error('status ' + rc); };
  function open(path) {
    check(calls.path_open(3, 0, ...name(path), 0, 102n | (1n << 21n), 0n, 1, 0));
    return view.getUint32(0, true);
  }
  fs.writeFileSync('bundle', 'old');
  fs.writeFileSync('bundle.tmp', 'new');
  const old = open('bundle'), staged = open('bundle.tmp');
  spawn(process.execPath, ['publish.cjs'], {stdio:'inherit'}).on('close', code => {
    check(code);
    view.setUint32(8, 256, true);
    view.setUint32(12, 1, true);
    bytes[256] = 33;
    check(calls.fd_write(old, 8, 1, 32));
    check(calls.fd_filestat_get(old, 64));
    view.setUint32(12, 16, true);
    check(calls.fd_pread(old, 8, 1, 0n, 32));
    console.log(Number(view.getBigUint64(88, true)), new TextDecoder().decode(bytes.slice(256, 256 + view.getUint32(32, true))));
    check(calls.fd_close(old));
    const reader = open('bundle');
    instance.exports.memory.grow(4);
    const mem = Buffer.from(instance.exports.memory.buffer);
    const size = 256 * 1024 + 37;
    mem.writeUInt32LE(size, 12);
    mem.fill('trailer', 256, 256 + size);
    check(calls.fd_write(staged, 8, 1, 32));
    console.log('wrote', mem.readUInt32LE(32));
    mem.fill(0, 256);
    mem.writeUInt32LE(size + 3, 12);
    check(calls.fd_read(reader, 8, 1, 32));
    const data = mem.subarray(256, 256 + mem.readUInt32LE(32));
    console.log('read', data.length, data.equals(Buffer.concat([Buffer.from('new'), Buffer.alloc(size, 'trailer')])));
    console.log(fs.readFileSync('bundle.tmp', 'utf8'));
    // Leave both handles to process teardown.
  });
`;
