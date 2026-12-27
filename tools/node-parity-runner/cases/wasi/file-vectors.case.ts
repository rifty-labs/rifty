import type { ParityCase } from '../../src/types.ts';
import { WASI_POLL_JS } from './poll-guest.ts';

const c: ParityCase = {
  stdin: [],
  setup: { files: { f: 'abcdefgh' } },
  code: `
    ${WASI_POLL_JS}
    const fs = require('node:fs');
    const rights = 102n | (1n << 21n);
    const open = (out, flags = 0) => calls.path_open(3, 0, ...name('f'), flags, rights, 0n, 0, out);
    if (open(0)) throw Error('open');
    const fd = view.getUint32(0, true);
    function vector(i, ptr, len) {
      view.setUint32(8 + 8*i, ptr, true);
      view.setUint32(12 + 8*i, len, true);
    }
    const tell = () => [calls.fd_tell(fd, 21000), Number(view.getBigUint64(21000, true))];
    const end = bytes.length;
    const io = (op, table = 8, count = 2, result = 40) => {
      view.setUint32(40, 99, true);
      const rc = op.startsWith('fd_p') ? calls[op](fd, table, count, 0n, result) : calls[op](fd, table, count, result);
      console.log(op, rc, view.getUint32(40, true));
    };
    for (const op of ['fd_read','fd_pread','fd_write','fd_pwrite']) {
      vector(0, 256, 2);
      vector(1, end-1, 2);
      io(op);
      vector(1, end, 0);
      io(op);
      vector(1, end-2, 2);
      io(op, end-8);
      io(op, 8, 2, end-3);
      console.log('unchanged', ...tell(), fs.readFileSync('f','hex'), bytes[256]);
    }
    // uvwasi decodes all guest memory before checking the descriptor rights.
    if (calls.path_open(3, 0, ...name('f'), 0, 2n, 0n, 0, 0)) throw Error('open read only');
    const ro = view.getUint32(0, true);
    vector(1, end-1, 2);
    console.log('bad vector on reader', calls.fd_write(ro,8,2,40), calls.fd_pread(ro,8,2,0n,40),calls.fd_seek(ro,1n,0,end-7));
    vector(1, end-2, 2);
    console.log('valid vector on reader', calls.fd_write(ro,8,2,40),calls.fd_pread(ro,8,2,0n,40),calls.fd_close(ro));
    console.log('bad open', open(end-3,8), fs.statSync('f').size);
    bytes[end-1] = 102;
    console.log('bad name', calls.path_open(3, 0, end-1, 2, 8, rights, 0n, 0, 0), fs.statSync('f').size);
    console.log('bad seek', calls.fd_seek(fd, 7n, 0, end-7), ...tell());
    console.log('bad stat', calls.fd_filestat_get(fd,end-63), calls.fd_tell(fd,end-7),calls.fd_fdstat_get(fd,end-23));
    // Scatter in order even when the first destination overwrites the second descriptor.
    for (const first of [256,16]) {
      vector(0,first,4);
      vector(1,258,4);
      io('fd_pread');
      console.log([...bytes.slice(256,262)].join());
    }
    // Overlapping sources. Store the result over the first source after the write.
    vector(0,256,3);
    vector(1,257,3);
    io('fd_pwrite',8,2,256);
    console.log(view.getUint32(256,true),fs.readFileSync('f','hex'));
    // Linux readv/preadv take IOV_MAX entries, including empties. libuv continues writes.
    fs.writeFileSync('f','x'.repeat(5000));
    for (let i=0;i<1025;i++) vector(i,16000, i===0 ? 0 : 2);
    for (const op of ['fd_pread','fd_read','fd_pwrite','fd_write']) {
      console.log(op,op.startsWith('fd_p') ? calls[op](fd,8,1025,0n,20000) : calls[op](fd,8,1025,20000),view.getUint32(20000,true), ...tell());
    }
    vector(1024,end,1);
    console.log('bad tail',calls.fd_pread(fd,8,1025,0n,20000));
    console.log('close',calls.fd_close(fd));
  `,
};

export default c;
