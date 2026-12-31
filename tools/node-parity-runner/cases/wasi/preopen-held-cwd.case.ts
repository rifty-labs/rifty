import type { ParityCase } from '../../src/types.ts';
import { FILE_GUEST_JS } from './file-guest.ts';
import { DROP_WASI_WARNING_JS } from './guest.ts';

/**
 * A relative preopen is opened from the cwd's directory, not its name (`uvwasi_init`: `realpath(3)`
 * from the held cwd): moved, the directory is at its new name; removed, `UVWASI_ENOENT` — also when
 * the old name holds a new directory. Once made, the WASI keeps the path it opened (a later move of
 * the directory is not followed).
 */
export default {
  stdin: [], // A process of its own: its cwd is there in both.
  code: `
    ${DROP_WASI_WARNING_JS}
    ${FILE_GUEST_JS}
    const fs = require('node:fs');
    const ROOT = fs.realpathSync('.');
    const ops = [{ stat: '.' }, { read: 'f' }, { stat: 'only-old' }, { write: 'w', text: 'from wasi' }];
    let n = 0;
    // s<n>/p/a holds f='old', only-old, sub/; the process chdirs into p/a, then 'moved' is renamed
    // to 'to' (or removed), and p/a is made again with f='new', sub/.
    function scene(label, preopen, { moved = 'p/a', to = 'q/b', remove = false, recreate = true, after } = {}) {
      const base = 's' + n++;
      process.chdir(ROOT);
      fs.mkdirSync(base + '/p/a/sub', { recursive: true });
      fs.mkdirSync(base + '/q');
      fs.writeFileSync(base + '/p/a/f', 'old');
      fs.writeFileSync(base + '/p/a/only-old', '');
      process.chdir(base + '/p/a');
      if (remove) fs.rmSync(ROOT + '/' + base + '/' + moved, { recursive: true });
      else fs.renameSync(ROOT + '/' + base + '/' + moved, ROOT + '/' + base + '/' + to);
      if (recreate) {
        fs.mkdirSync(ROOT + '/' + base + '/p/a/sub', { recursive: true });
        fs.writeFileSync(ROOT + '/' + base + '/p/a/f', 'new');
      }
      const host = typeof preopen === 'function' ? preopen(ROOT + '/' + base) : preopen;
      let result;
      try {
        result = fileGuest({ preopens: { '/': host } }, ops, after && (() => after(ROOT + '/' + base))).join(', ');
      } catch (error) {
        result = [error.name, error.code, error.errno, error.syscall, error.message].join('|');
      }
      process.chdir(ROOT);
      const tree = fs.readdirSync(base, { recursive: true }).sort().map((p) => {
        const at = base + '/' + p;
        return fs.statSync(at).isFile() ? p + '=' + fs.readFileSync(at, 'utf8') : p + '/';
      });
      console.log(label, '->', result);
      console.log('  ', tree.join(' '));
    }
    scene('renamed, old name made again: .', '.');
    scene('renamed: .', '.', { recreate: false });
    scene('renamed, made again: sub', 'sub');
    scene('renamed, made again: ./sub/', './sub/');
    scene('renamed, made again: ..', '..');
    scene('renamed, made again: ../a', '../a');
    scene('renamed, made again: absolute', (base) => base + '/p/a');
    scene('parent renamed, made again: .', '.', { moved: 'p', to: 'q/b' });
    scene('parent renamed, made again: ../..', '../..', { moved: 'p', to: 'q/b' });
    scene('removed, made again: .', '.', { remove: true });
    scene('removed: .', '.', { remove: true, recreate: false });
    scene('removed, made again: ..', '..', { remove: true });
    scene('removed, made again: sub', 'sub', { remove: true });
    scene('removed, made again: absolute', (base) => base + '/p/a', { remove: true });
    scene('parent removed, made again: .', '.', { moved: 'p', remove: true });
    // Made where the cwd is now (q/b), then q/b renamed to q/c and q/b made again.
    scene('renamed, made, renamed again: .', '.', {
      recreate: false,
      after: (base) => { fs.renameSync(base + '/q/b', base + '/q/c'); fs.mkdirSync(base + '/q/b'); },
    });
  `,
} satisfies ParityCase;
