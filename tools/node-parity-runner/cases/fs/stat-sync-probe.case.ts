import type { ParityCase } from '../../src/types.ts';

export default {
  cwd: '/project',
  code: `
    const fs = require('node:fs');
    fs.mkdirSync('dir');
    fs.writeFileSync('dir/file', 'abc');
    fs.symlinkSync('dir', 'D');
    fs.symlinkSync('dir/file', 'F');
    fs.symlinkSync('gone', 'dangling');
    fs.symlinkSync('loop', 'loop');
    for (const path of ['D/', 'D/file', 'F', 'F/', 'F/x', 'F/.', 'missing/../dir',
                        'dangling', 'loop', 'loop/', '', 'bad\\0name', 'created']) {
      const reads = [];
      const options = {
        get bigint() { reads.push('bigint'); return true; },
        get throwIfNoEntry() {
          reads.push('throwIfNoEntry');
          if (path === 'created') fs.writeFileSync(path, 'new');
          return false;
        },
      };
      try {
        const s = fs.statSync(path, options);
        console.log(path, reads.join(','), s === undefined ? 'miss' :
          s.isDirectory() ? 'dir' : typeof s.size + ':' + s.size);
      } catch (e) {
        console.log(path, reads.join(','), e.code, e.syscall, e.path);
      }
    }
    const sentinel = { code: 'ENOENT' };
    try {
      fs.statSync('F', { get bigint() { throw sentinel; }, throwIfNoEntry: false });
    } catch (e) { console.log('getter escaped', e === sentinel); }
    const name = Buffer.from('X');
    console.log('changed path', fs.statSync(name, {
      get bigint() { name[0] = 70; return false; },
      throwIfNoEntry: false,
    })?.size);
    try { fs.statSync('F', null); } catch (e) { console.log(e.name); }
  `,
} satisfies ParityCase;
