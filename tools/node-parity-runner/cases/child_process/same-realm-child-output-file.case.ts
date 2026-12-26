import type { ParityCase } from '../../src/types.ts';

// A file given to a child as its output is the child's too (Node: a dup): it outlives this program's
// close and a rename, and an fd opened meanwhile is another file's.
export default {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/child.cjs': `
        const fs = require('node:fs');
        const wait = setInterval(() => {
          if (!fs.existsSync('go')) return;
          clearInterval(wait);
          process.stdout.write('late', () => process.stderr.write(' both'));
        }, 5);
      `,
    },
  },
  code: `
    const fs = require('node:fs');
    const { spawn } = require('node:child_process');
    const log = fs.createWriteStream('log');
    log.once('open', () => {
      const child = spawn('node', ['child.cjs'], { stdio: ['ignore', log, log] });
      child.on('close', code => {
        console.log(code, fs.readFileSync('log.1', 'utf8'), fs.readFileSync('log', 'utf8'));
      });
      log.write('early ', () => log.close(() => {
        fs.renameSync('log', 'log.1');
        fs.writeFileSync('log', 'new');
        fs.closeSync(fs.openSync('log', 'r'));
        fs.writeFileSync('go', '');
      }));
    });
  `,
} satisfies ParityCase;
