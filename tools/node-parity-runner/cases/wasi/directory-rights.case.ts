import type { ParityCase } from '../../src/types.ts';
import { WASI_POLL_JS } from './poll-guest.ts';

// Which right of a directory fd each call needs: every right in turn left out of an open one.
const c: ParityCase = {
  stdin: [],
  code: `
    ${WASI_POLL_JS}
    const fs = require('node:fs');
    const u32 = (at) => view.getUint32(at, true);
    const put = (at, text) => {
      bytes.set(new TextEncoder().encode(text), at);
      return [at, text.length];
    };
    calls.fd_fdstat_get(3, 9200);
    const own = view.getBigUint64(9208, true);
    const inheriting = view.getBigUint64(9216, true);
    console.log('preopen', own.toString(2));
    const fresh = (rights) => {
      fs.rmSync('d', { recursive: true, force: true });
      fs.mkdirSync('d/s', { recursive: true });
      fs.writeFileSync('d/f', 'x');
      fs.symlinkSync('f', 'd/l');
      const errno = calls.path_open(3, 0, ...name('d'), 2, rights, inheriting, 0, 9200);
      if (errno !== 0) throw new Error('open ' + errno);
      return u32(9200);
    };
    const ops = {
      path_open: (d) => calls.path_open(d, 0, ...name('f'), 0, 2n, 0n, 0, 9200),
      'path_open creat': (d) => calls.path_open(d, 0, ...name('new'), 1, 2n, 0n, 0, 9200),
      'path_open trunc': (d) => calls.path_open(d, 0, ...name('f'), 8, 64n, 0n, 0, 9200),
      fd_readdir: (d) => calls.fd_readdir(d, 4096, 512, 0n, 9200),
      path_create_directory: (d) => calls.path_create_directory(d, ...name('m')),
      path_filestat_get: (d) => calls.path_filestat_get(d, 0, ...name('f'), 9200),
      path_filestat_set_times: (d) => calls.path_filestat_set_times(d, 0, ...name('f'), 1n, 1n, 5),
      path_readlink: (d) => calls.path_readlink(d, ...name('l'), 13000, 50, 9200),
      path_rename: (d) => calls.path_rename(d, ...name('f'), d, ...put(12500, 'g')),
      // No hard links in rifty: EPERM once the rights are there, 0 in Node.
      path_link: (d) => (calls.path_link(d, 0, ...name('f'), d, ...put(12500, 'h')) === 76 ? 76 : 0),
      path_symlink: (d) => calls.path_symlink(...put(12500, 'f'), d, ...name('k')),
      path_unlink_file: (d) => calls.path_unlink_file(d, ...name('l')),
      path_remove_directory: (d) => calls.path_remove_directory(d, ...name('s')),
    };
    for (const [op, call] of Object.entries(ops)) {
      const needs = [];
      for (let bit = 0n; bit < 28n; bit++) {
        const right = 1n << bit;
        if (!(own & right)) continue;
        const errno = call(fresh(own & ~right));
        if (errno !== 0) needs.push(bit + '=' + errno);
      }
      console.log(op, 'needs', needs.join(' '));
    }
  `,
};

export default c;
