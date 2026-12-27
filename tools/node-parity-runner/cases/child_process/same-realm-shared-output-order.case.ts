import type { ParityCase } from '../../src/types.ts';

// Both outputs of a child on one file: its bytes in the order written, at the parent's offset. A failure's report too.
export default {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/child.cjs': `
        const fs = require('node:fs');
        fs.writeSync(1, 'a');
        fs.writeSync(2, 'b');
        fs.writeSync(1, 'c');
        console.log('d');
        console.error('e');
        console.log('f');
        process.channel?.unref();
      `,
      'project/fail.cjs': "throw new Error('child failure')",
    },
  },
  code: `
    const { fork, spawn } = require('node:child_process');
    const fs = require('node:fs');
    const { once } = require('node:events');
    (async () => {
      const fd = fs.openSync('log', 'w');
      fs.writeSync(fd, 'parent:');
      await once(spawn('node', ['child.cjs'], { stdio: ['ignore', fd, fd] }), 'close');
      fs.writeSync(fd, 'between:');
      const last = fork('child.cjs', { stdio: ['ignore', fd, fd, 'ipc'] });
      fs.closeSync(fd);
      await once(last, 'close');
      const stream = fs.createWriteStream('log', { flags: 'a' });
      await once(stream, 'open');
      await once(spawn('node', ['child.cjs'], { stdio: ['ignore', stream, stream] }), 'close');
      console.log(fs.readFileSync('log', 'utf8'));
      const err = fs.openSync('err', 'w');
      const failed = spawn('node', ['fail.cjs'], { stdio: ['ignore', 'ignore', err] });
      fs.closeSync(err);
      const [code] = await once(failed, 'close');
      console.log(code, fs.readFileSync('err', 'utf8').includes('Error: child failure'));
    })();
  `,
} satisfies ParityCase;
