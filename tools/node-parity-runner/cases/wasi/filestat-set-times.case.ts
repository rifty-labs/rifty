import type { ParityCase } from '../../src/types.ts';
import { WASI_POLL_JS } from './poll-guest.ts';

// `*_filestat_set_times`: which time each flag sets, links, fds. Refused flags are
// `times.test.ts`'s: uvwasi keeps the fd locked after them, and Node aborts at exit.
const c: ParityCase = {
  stdin: [],
  setup: { files: { f: 'x', 'd/g': 'x', 'e/h': 'x' } },
  code: `
    ${WASI_POLL_JS}
    const fs = require('node:fs');
    fs.symlinkSync('f', 'l');
    const shown = (path) => {
      const { atimeMs, mtimeMs } = fs.lstatSync(path);
      // Following a link reads it: its atime is the file system's.
      return (path === 'l' ? [mtimeMs] : [atimeMs, mtimeMs]).map((ms) => (Math.abs(ms - Date.now()) < 60000 ? 'now' : ms));
    };
    const ns = (ms) => BigInt(ms) * 1000000n;
    const reset = () => {
      fs.utimesSync('f', 1, 2);
      fs.lutimesSync('l', 3, 4);
      fs.utimesSync('d', 5, 6);
    };
    const [ATIM, ATIM_NOW, MTIM, MTIM_NOW] = [1, 2, 4, 8];
    for (const [row, path, follow, flags] of [
      ['both', 'f', 0, ATIM | MTIM],
      ['mtim', 'f', 0, MTIM],
      ['atim', 'f', 0, ATIM],
      ['now', 'f', 0, ATIM_NOW | MTIM_NOW],
      ['mtim now', 'f', 0, MTIM_NOW],
      ['none', 'f', 0, 0],
      ['link', 'l', 0, ATIM | MTIM],
      ['through link', 'l', 1, ATIM | MTIM],
      ['directory', 'd', 0, ATIM | MTIM],
      ['missing', 'nope', 0, ATIM | MTIM],
    ]) {
      reset();
      const errno = calls.path_filestat_set_times(3, follow, ...name(path), ns(5000), ns(6000), flags);
      console.log('path', row, errno, JSON.stringify(['f', 'l', 'd'].map(shown)));
    }
    // Beneath a directory opened to list only: neither its own times nor an entry's.
    const READDIR = 1n << 14n;
    for (const [row, rights] of [['list', READDIR], ['list and set', READDIR | (1n << 20n) | (1n << 23n)]]) {
      calls.path_open(3, 0, ...name('e'), 2, rights, 0n, 0, 9200);
      const dir = view.getUint32(9200, true);
      const entry = calls.path_filestat_set_times(dir, 0, ...name('h'), ns(5000), ns(6000), ATIM | MTIM);
      console.log(row, entry, calls.fd_filestat_set_times(dir, ns(5000), ns(6000), ATIM | MTIM), JSON.stringify(['e/h', 'e'].map(shown)));
    }
    const FILESTAT_SET_TIMES = 1n << 23n;
    calls.path_open(3, 0, ...name('f'), 0, 2n | FILESTAT_SET_TIMES, 0n, 0, 9200);
    const fd = view.getUint32(9200, true);
    calls.path_open(3, 0, ...name('f'), 0, 2n, 0n, 0, 9200);
    const reader = view.getUint32(9200, true);
    for (const [row, on, flags] of [
      ['both', fd, ATIM | MTIM],
      ['mtim now', fd, MTIM_NOW],
      ['none', fd, 0],
      ['without the right', reader, ATIM | MTIM],
      ['a directory', 3, ATIM | MTIM],
      ['bad fd', 99, ATIM | MTIM],
      ['stdout', 1, ATIM | MTIM],
    ]) {
      reset();
      console.log('fd', row, calls.fd_filestat_set_times(on, ns(5000), ns(6000), flags), JSON.stringify(['f', '.'].map(shown)));
    }
  `,
};

export default c;
