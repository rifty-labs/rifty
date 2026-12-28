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

    const paths = ['F', 'absent', name, new Uint8Array(name), require('node:url').pathToFileURL('F'),
                   new Uint16Array(1), null, 'bad\\0name'];
    const original = globalThis.Uint8Array;
    const results = [];
    try {
      globalThis.Uint8Array = undefined;
      for (const path of paths) {
        const reads = [];
        try {
          const s = fs.statSync(path, {
            get bigint() { reads.push('bigint'); return true; },
            get throwIfNoEntry() { reads.push('probe'); return false; },
          });
          results.push([reads, s === undefined ? 'miss' : typeof s.size]);
        } catch (e) { results.push([reads, e.code]); }
      }
    } finally { globalThis.Uint8Array = original; }
    console.log(JSON.stringify(results));
  `,
} satisfies ParityCase;
