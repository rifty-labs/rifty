import type { ParityCase } from '../../src/types.ts';

/**
 * An fd and a `FileHandle` are the file, not its path (ADR-0645): every call by descriptor after the file
 * was moved, replaced, unlinked. Streams and the other hosts: `open-file.cjs` (`isolate-host` fixtures).
 */
const c: ParityCase = {
  code: `
    const fs = require('node:fs');
    const show = (fn) => { try { return fn(); } catch (e) { return e.code + ' ' + e.syscall; } };
    const settled = (fn) => fn().catch((e) => e.code + ' ' + e.syscall);
    const get = (fd) => { const b = Buffer.alloc(32); return b.toString('latin1', 0, fs.readSync(fd, b, 0, 32, 0)); };
    const stat = (s) => [s.size, s.nlink, s.mode & 0o777, s.mtimeMs, s.isDirectory()].join();
    const tree = () => fs.readdirSync('x', { recursive: true }).sort().map((n) => {
      const s = fs.statSync('x/' + n);
      return n + (s.isDirectory() ? '/' : '=' + fs.readFileSync('x/' + n, 'latin1'));
    }).join(' ');
    const CHANGES = {
      renamed: () => fs.renameSync('x/d/f', 'x/d/g'),
      'renamed, another there': () => { fs.renameSync('x/d/f', 'x/d/g'); fs.writeFileSync('x/d/f', 'other'); },
      'its directory renamed': () => { fs.renameSync('x/d', 'x/e'); fs.mkdirSync('x/d'); fs.writeFileSync('x/d/f', 'other'); },
      unlinked: () => fs.unlinkSync('x/d/f'),
      'unlinked, another there': () => { fs.rmSync('x/d/f'); fs.writeFileSync('x/d/f', 'other'); },
      'replaced by a rename': () => { fs.writeFileSync('x/n', 'other'); fs.renameSync('x/n', 'x/d/f'); },
      'its directory removed': () => fs.rmSync('x/d', { recursive: true }),
      rewritten: () => fs.writeFileSync('x/d/f', 'other'),
    };
    const fresh = () => {
      fs.rmSync('x', { recursive: true, force: true });
      fs.mkdirSync('x/d', { recursive: true });
      fs.writeFileSync('x/d/f', '0123456789');
    };
    (async () => {
      for (const [name, change] of Object.entries(CHANGES)) {
        fresh();
        const fd = fs.openSync('x/d/f', 'r+');
        const end = fs.openSync('x/d/f', 'a+');
        const ino = fs.fstatSync(fd).ino;
        change();
        console.log(name, JSON.stringify([
          get(fd),
          show(() => fs.writeSync(fd, 'AB', 2)),
          show(() => fs.writeSync(end, '!', 0)),
          show(() => fs.writevSync(fd, [Buffer.from('v'), Buffer.from('w')], 0)),
          get(end),
          show(() => fs.appendFileSync(end, '+')),
          show(() => fs.ftruncateSync(fd, 9)),
          show(() => fs.fchmodSync(fd, 0o640)),
          show(() => fs.futimesSync(fd, 5, 7)),
          show(() => fs.fsyncSync(fd)),
          show(() => fs.fdatasyncSync(fd)),
          stat(fs.fstatSync(end)),
          fs.fstatSync(end).ino === ino,
          fs.readFileSync(fd, 'latin1'),
          show(() => fs.writeFileSync(fd, 'Z')),
        ]), tree());
        fs.closeSync(fd);
        console.log(get(end), show(() => fs.fstatSync(fd)));
        fs.closeSync(end);

        fresh();
        const h = await fs.promises.open('x/d/f', 'r+');
        change();
        console.log(name, 'handle', JSON.stringify([
          (await h.read(Buffer.alloc(4), 0, 4, 1)).buffer.toString('latin1'),
          await settled(async () => (await h.write('CD', 3)).bytesWritten),
          await settled(async () => (await h.writev([Buffer.from('q')], 0)).bytesWritten),
          await settled(() => h.truncate(8)),
          await settled(() => h.utimes(5, 7)),
          await settled(() => h.chmod(0o600)),
          await settled(() => h.sync()),
          stat(await h.stat()),
          await settled(() => h.readFile('latin1')),
          await settled(() => h.appendFile('+')),
        ]), tree());
        await h.close();
      }
      fresh();
      const dir = fs.openSync('x/d', 'r');
      fs.rmSync('x/d', { recursive: true });
      fs.mkdirSync('x/d');
      const st = fs.fstatSync(dir);
      console.log('directory', st.isDirectory(), st.nlink, show(() => get(dir)), st.ino === fs.statSync('x/d').ino);
      fs.closeSync(dir);

      // Two opens of one file are two offsets over the same bytes, a name or none.
      fresh();
      const [r, w] = [fs.openSync('x/d/f', 'r'), fs.openSync('x/d/f', 'w')];
      fs.unlinkSync('x/d/f');
      const b = Buffer.alloc(4);
      fs.writeSync(w, 'abcdef');
      console.log(fs.readSync(r, b), b.toString(), fs.writeSync(w, 'gh'), fs.readSync(r, b), b.toString(), tree());

      // Reading an argument may close the fd.
      for (const call of ['readSync', 'writeSync']) {
        fresh();
        const fd = fs.openSync('x/d/f', 'r+');
        const closes = { get offset() { fs.closeSync(fd); return 0; } };
        console.log(call, show(() => fs[call](fd, b, closes)), tree());
      }
      fresh();
      const last = fs.openSync('x/d/f', 'r+');
      const closing = Object.defineProperty(Buffer.alloc(4), 'byteLength', { get() { show(() => fs.closeSync(last)); return 4; } });
      console.log(show(() => fs.readSync(last, closing)));
      console.log(show(() => fs.futimesSync(99999, {}, 1)));
    })();
  `,
};
export default c;
