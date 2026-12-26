import type { ParityCase } from '../../src/types.ts';

/**
 * A file held open inside a tree that a recursive remove takes (every async form, and `rmSync` beside
 * them): its fd and its `FileHandle` stay the file — read, write, truncate, stat — and the name is gone.
 * The sync-form matrix: `open-file-outlives-its-name`.
 */
const c: ParityCase = {
  cwd: '/project',
  stdin: [],
  code: `
    const fs = require('node:fs');
    process.removeAllListeners('warning'); process.on('warning', () => {});
    const show = (fn) => { try { return fn(); } catch (e) { return e.code + ' ' + e.syscall; } };
    const settled = (fn) => fn().catch((e) => e.code + ' ' + e.syscall);
    const get = (fd) => { const b = Buffer.alloc(32); return b.toString('latin1', 0, fs.readSync(fd, b, 0, 32, 0)); };
    const stat = (s) => [s.size, s.nlink, s.isFile()].join();
    const cb = (f) => new Promise((res, rej) => f((e) => (e ? rej(e) : res())));
    const FORMS = {
      rmSync: async () => fs.rmSync('x', { recursive: true, force: true }),
      rm: () => cb((d) => fs.rm('x', { recursive: true, force: true }, d)),
      'rm without force': () => cb((d) => fs.rm('x', { recursive: true }, d)),
      'promises.rm': () => fs.promises.rm('x', { recursive: true, force: true }),
      rmdir: () => cb((d) => fs.rmdir('x', { recursive: true }, d)),
      'promises.rmdir': () => fs.promises.rmdir('x', { recursive: true }),
    };
    const fresh = () => {
      fs.rmSync('x', { recursive: true, force: true });
      fs.mkdirSync('x/d/e', { recursive: true });
      fs.writeFileSync('x/d/f', '0123456789');
      fs.writeFileSync('x/d/e/g', 'g');
    };
    (async () => {
      for (const [name, remove] of Object.entries(FORMS)) {
        fresh();
        const fd = fs.openSync('x/d/f', 'r+');
        const h = await fs.promises.open('x/d/f', 'r+');
        await remove();
        console.log(name, JSON.stringify([
          fs.existsSync('x'),
          get(fd),
          show(() => fs.writeSync(fd, 'AB', 2)),
          stat(fs.fstatSync(fd)),
          show(() => fs.ftruncateSync(fd, 8)),
          (await h.read(Buffer.alloc(8), 0, 8, 0)).buffer.toString('latin1'),
          await settled(async () => (await h.write('CD', 4)).bytesWritten),
          stat(await h.stat()),
          await settled(() => h.readFile('latin1')),
          get(fd),
        ]));
        fs.closeSync(fd);
        await h.close();
        console.log(name, 'closed', show(() => fs.fstatSync(fd)), fs.existsSync('x'));
      }
    })();
  `,
};
export default c;
