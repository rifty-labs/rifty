import type { ParityCase } from '../../src/types.ts';
import { WASI_POLL_JS } from './poll-guest.ts';

const c: ParityCase = {
  stdin: [],
  setup: { files: { f: 'ab' } },
  code: `
    ${WASI_POLL_JS}
    const fs = require('node:fs');
    const rights = 102n | (7n << 21n); // read, seek, tell, write, stat, resize, times
    function open(flags = 0, oflags = 0) {
      const rc = calls.path_open(3, 0, ...name('f'), oflags, rights, 0n, flags, 0);
      if (rc) throw Error('open ' + rc);
      return view.getUint32(0, true);
    }
    const u64 = at => Number(view.getBigUint64(at, true));
    function show(fd) {
      view.setUint32(8, 256, true);
      view.setUint32(12, 32, true);
      const errors = [calls.fd_pread(fd, 8, 1, 0n, 40), calls.fd_tell(fd, 48), calls.fd_filestat_get(fd, 64)];
      console.log(JSON.stringify([errors, u64(48), u64(88), u64(96), [...bytes.slice(256, 256 + view.getUint32(40, true))]]));
    }
    function write(fd, pos) {
      bytes.set([88,89], 200);
      for (let i = 0; i < 2; i++) {
        view.setUint32(8+i*8, 200+i, true);
        view.setUint32(12+i*8, 1, true);
      }
      console.log('write', pos === undefined ? calls.fd_write(fd, 8, 2, 40) : calls.fd_pwrite(fd, 8, 2, pos, 40), view.getUint32(40, true));
    }
    const a = open(), b = open(), append = open(1);
    write(a, 3n);
    show(b);
    write(b);
    show(a);
    fs.writeFileSync('f', 'hello');
    view.setUint32(8, 256, true);
    view.setUint32(12, 32, true);
    console.log('read', calls.fd_read(b, 8, 1, 40), [...bytes.slice(256, 256 + view.getUint32(40, true))].join());
    console.log('end', calls.fd_seek(a, -1n, 2, 48), u64(48));
    write(append);
    show(append);
    write(append, 0n);
    show(append);
    console.log('shrink', calls.fd_filestat_set_size(b, 2n));
    show(b);
    write(a);
    show(b);
    fs.renameSync('f', 'moved');
    fs.writeFileSync('f', 'replacement');
    write(a, 1n);
    console.log('times', calls.fd_filestat_set_times(b, 0n, 5000000000n, 4), fs.statSync('moved').mtimeMs === 5000);
    fs.unlinkSync('moved');
    write(append);
    show(b);
    console.log('paths', fs.existsSync('moved'), fs.readFileSync('f','utf8'));
    const other = open();
    const trunc = open(0, 8);
    show(other);
    const left = open(1), right = open(1);
    write(left);
    write(right);
    write(left);
    show(right);
    show(other);
    for (const fd of [a,b,append,other,trunc,left,right]) console.log('close', calls.fd_close(fd));
  `,
};

export default c;
