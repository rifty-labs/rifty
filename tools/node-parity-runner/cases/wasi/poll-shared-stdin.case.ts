import type { ParityCase } from '../../src/types.ts';
import { WASI_POLL_JS } from './poll-guest.ts';

// Two children poll the stdin they share with their parent. Polling moves nothing: whoever reads
// first gets it all, in order, while a poller lives and after one was killed.
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  stdin: ['one', 'two'].map((text) => new TextEncoder().encode(text)),
  setup: {
    files: {
      'child.cjs': `
        ${WASI_POLL_JS}
        require('node:fs').writeSync(1, JSON.stringify(poll([{ read: 0 }])[1].slice(0, 3)));
        setInterval(() => {}, 10000);
      `,
    },
  },
  code: `
    const fs = require('node:fs');
    const { spawn } = require('node:child_process');
    const poller = (polled) => {
      const child = spawn(process.execPath, ['child.cjs'], { stdio: ['inherit', 'pipe', 'inherit'] });
      child.stdout.once('data', (found) => {
        console.log('polled', String(found));
        polled(child);
      });
    };
    const rest = (row) => {
      const b = Buffer.alloc(32);
      let text = '';
      for (let n; (n = fs.readSync(0, b)) > 0; ) text += b.toString('utf8', 0, n);
      console.log(row, JSON.stringify(text));
    };
    poller((first) => poller((second) => {
      first.on('close', () => {
        rest('beside a poller');
        second.on('close', () => rest('after both'));
        second.kill('SIGKILL');
      });
      first.kill('SIGKILL');
    }));
  `,
};

export default c;
