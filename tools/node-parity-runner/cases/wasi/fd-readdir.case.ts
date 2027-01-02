import type { ParityCase } from '../../src/types.ts';
import { WASI_POLL_JS } from './poll-guest.ts';

const c: ParityCase = {
  stdin: [],
  setup: { files: { 'd/a.txt': '', 'd/b.txt': '', 'd/c.txt': '', 'd/d.txt': '' } },
  code: `
    ${WASI_POLL_JS}
    const errno = calls.path_open(3, 0, ...name('d'), 2, 1n << 14n, 0n, 0, 9200);
    if (errno) throw new Error('path_open ' + errno);
    const dir = view.getUint32(9200, true);
    // One 29-byte record, then nothing, a partial header, or a partial name.
    for (const size of [29, 33, 56]) {
      const names = [];
      let cookie = 0n;
      for (let page = 0; page < 5; page++) {
        const rc = calls.fd_readdir(dir, 0, size, cookie, 9200);
        if (rc) throw new Error('fd_readdir ' + rc);
        const used = view.getUint32(9200, true);
        if (!used) {
          console.log(size, 'EOF');
          break;
        }
        cookie = view.getBigUint64(0, true);
        const len = view.getUint32(16, true);
        console.log(size, used, String(cookie), len, view.getUint8(20));
        names.push(new TextDecoder().decode(bytes.slice(24, 24 + len)));
        if (used < size) break;
      }
      // Native directory order is filesystem-dependent.
      console.log(names.sort().join(','));
    }
  `,
};

export default c;
