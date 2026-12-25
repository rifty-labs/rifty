import type { ParityCase } from '../../src/types.ts';
import { WASI_POLL_JS } from './poll-guest.ts';

// A guest waiting for its stdin: an idle pipe lets the clock win, bytes and the end of the pipe
// wake it, and polling takes nothing from the pipe. The parent answers what the child prints.
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: {
    files: {
      'child.cjs': `
        ${WASI_POLL_JS}
        const fs = require('node:fs');
        const say = (...row) => fs.writeSync(1, row.map((x) => JSON.stringify(x)).join(' ') + '\\n');
        const wait = [{ clock: 1, ms: 60000 }, { read: 0 }];
        say('idle', poll([{ read: 0 }, { clock: 1, ms: 30 }]));
        say('data', poll(wait));
        say('still there', poll([{ read: 0 }]), readStdin());
        say('idle again', poll([{ read: 0 }, { clock: 1, ms: 0 }]));
        poll([{ clock: 1, ms: 300 }]); // the hangup comes a moment after the bytes
        say('last data', poll([{ read: 0 }]), readStdin());
        say('end', poll([{ read: 0 }]), readStdin());
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['child.cjs'], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (chunk) => {
      const before = out;
      out += chunk;
      const seen = (row) => !before.includes(row) && out.includes(row);
      if (seen('"idle"')) child.stdin.write('hey');
      if (seen('"idle again"')) child.stdin.end('bye');
    });
    child.on('close', (code) => console.log(code + '\\n' + out));
  `,
};

export default c;
