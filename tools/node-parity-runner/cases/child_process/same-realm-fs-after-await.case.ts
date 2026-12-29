import type { ParityCase } from '../../src/types.ts';

// A same-realm child's fs calls made after an await are still its own: its loop waits for them,
// its file and stdout are whole at its close (B04). FileHandle members, module promises, the
// callback form, a handle's readFile and stream, a directory's entries and a glob, each in its own child.
const listed = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`project/d/${i}`, '']));
export default {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      ...listed,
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
          sync: async () => {
            await fs.promises.writeFile(file, 'part1 ');
            fs.appendFileSync(file, 'part2');
            fs.writeSync(1, 'to stdout\\n');
            fs.writeSync(2, 'to stderr\\n');
          },
          opendir: async () => count(await fs.promises.opendir('d', { bufferSize: 1 })),
          opendirSync: async () => {
            await fs.promises.stat('d');
            await count(fs.opendirSync('d', { bufferSize: 1 }));
          },
          opendirCallback: async () => {
            await fs.promises.stat('d');
            await count(await new Promise((done) =>
              fs.opendir('d', { bufferSize: 1 }, (_, dir) => done(dir))));
          },
          glob: async () => count(fs.promises.glob('d/*')),
          globCallback: async () => {
            await fs.promises.stat('d');
            await count(await new Promise((done) => fs.glob('d/*', (_, found) => done(found))));
          },
        };
        const count = async (entries) => {
          let n = 0;
          for await (const _ of entries) n++;
          await fs.promises.writeFile(file, 'entries ' + n);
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
      for (const which of ['handle', 'module', 'callback', 'readFile', 'stream', 'sync',
        'opendir', 'opendirSync', 'opendirCallback', 'glob', 'globCallback']) await run(which);
    })();
  `,
} satisfies ParityCase;
