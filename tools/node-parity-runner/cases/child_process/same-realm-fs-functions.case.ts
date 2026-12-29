import type { ParityCase } from '../../src/types.ts';

// What a same-realm child sees of its own `fs` functions (B04): its callers in an error's stack, the
// class an entry names, and a start whatever its parent did to `fs.promises`.
export default {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/d/a': '',
      'project/child.cjs': `
        const fs = require('node:fs');
        const read = (name) => {
          try { fs[name]('missing'); } catch (e) {
            console.log(name, e.code, e.stack.match(/ at (read|load|main) /g).join(''));
          }
        };
        const load = (name) => { read(name); };
        const main = (name) => { load(name); };
        const all = () => {
          for (const name of ['statSync', 'readFileSync', 'openSync', 'rmSync', 'opendirSync']) main(name);
        };
        all();
        fs.promises.stat('d').then(all);
        const dir = fs.opendirSync('d');
        const entry = dir.readSync();
        dir.closeSync();
        console.log(dir.constructor === fs.Dir, entry.constructor === fs.Dirent);
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    Object.freeze(require('node:fs').promises);
    const child = spawn('node', ['child.cjs'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code, signal) => console.log(code, signal, out, err));
  `,
} satisfies ParityCase;
