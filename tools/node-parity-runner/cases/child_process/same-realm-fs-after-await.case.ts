import type { ParityCase } from '../../src/types.ts';

// A same-realm child's fs calls made after an await are still its own: its loop waits for them,
// its file and stdout are whole at its close (B04). FileHandle members, module promises, the
// callback form, a handle's readFile and stream, each in its own child.
export default {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/child.cjs': `
        const fs = require('node:fs');
        const which = process.argv[2];
        const file = which + '.txt';
        const shapes = {
          handle: async () => {
            const h = await fs.promises.open(file, 'w+');
            await h.write('part1 ');
            await h.write('part2 ');
            await h.sync();
            await h.write('part3');
            await h.datasync();
            const { bytesRead } = await h.read(Buffer.alloc(5), 0, 5, 0);
            console.log('read', bytesRead, (await h.stat()).size);
            await h.close();
          },
          module: async () => {
            await fs.promises.writeFile(file, 'part1 ');
            await fs.promises.appendFile(file, 'part2 ');
            await fs.promises.appendFile(file, 'part3');
            console.log('read', (await fs.promises.readFile(file, 'utf8')).length);
          },
          callback: async () => {
            await Promise.resolve();
            const fd = fs.openSync(file, 'w');
            await new Promise((done) => fs.write(fd, 'part1 part2 part3', done));
            await new Promise((done) => fs.fsync(fd, done));
            await new Promise((done) => fs.close(fd, done));
          },
          readFile: async () => {
            await fs.promises.writeFile(file, 'part1 part2 part3');
            const h = await fs.promises.open(file);
            console.log('read', (await h.readFile('utf8')).length);
            await h.close();
          },
          stream: async () => {
            const h = await fs.promises.open(file, 'w');
            const s = h.createWriteStream();
            s.write('part1 '); s.write('part2 '); s.end('part3');
            await new Promise((done) => s.on('close', done));
          },
        };
        shapes[which]().then(
          () => console.log('done ' + which),
          (e) => console.log('caught ' + e.code + ' ' + e.syscall),
        );
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const fs = require('node:fs');
    const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return e.code; } };
    const run = (which) => new Promise((done) => {
      const child = spawn('node', ['child.cjs', which], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.on('close', (code, signal) => {
        const atClose = read(which + '.txt');
        setTimeout(() => {
          console.log(JSON.stringify([which, code, signal, out, err, atClose, read(which + '.txt')]));
          done();
        }, 50);
      });
    });
    (async () => {
      for (const which of ['handle', 'module', 'callback', 'readFile', 'stream']) await run(which);
    })();
  `,
} satisfies ParityCase;
