import type { ParityCase } from '../../src/types.ts';
import { WASI_POLL_JS } from './poll-guest.ts';

// A child's poll beside a parent that computes: its clock wins on time, the input comes when it is
// written. A polled fd 0 no longer blocks a read (uvwasi's poll leaves it non-blocking): `EAGAIN`,
// from the guest and from `fs`. `stdio: 'ignore'` is `/dev/null`, which epoll refuses.
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  setup: {
    files: {
      'child.cjs': `
        ${WASI_POLL_JS}
        const fs = require('node:fs');
        const say = (...row) => fs.writeSync(1, row.map((x) => JSON.stringify(x)).join(' ') + '\\n');
        const tried = (read) => { try { return read(); } catch (e) { return [e.code, e.errno, e.syscall, e.message]; } };
        say('up');
        poll([{ clock: 1, ms: 250 }]);
        const before = performance.now();
        const events = poll([{ read: 0 }, { clock: 1, ms: 45 }]);
        say('beside a busy parent', events, performance.now() - before < 700 ? 'on time' : 'late');
        say('nothing there', readStdin()[0]);
        say('nothing for fs', tried(() => fs.readSync(0, Buffer.alloc(8))));
        fs.read(0, Buffer.alloc(8), 0, 8, null, (e) => {
          say('nor its callback', e.code);
          say('written', poll([{ read: 0 }]), readStdin());
        });
      `,
      'ignored.cjs': `
        ${WASI_POLL_JS}
        require('node:fs').writeSync(1, JSON.stringify([poll([{ read: 0 }]), readStdin()]));
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['child.cjs'], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (chunk) => {
      if (out === '') {
        for (const until = performance.now() + 1500; performance.now() < until; );
        setTimeout(() => child.stdin.write('late'), 300);
      }
      out += chunk;
    });
    child.on('close', (code) => {
      console.log(code + '\\n' + out);
      const ignored = spawn(process.execPath, ['ignored.cjs'], { stdio: ['ignore', 'pipe', 'inherit'] });
      ignored.stdout.on('data', (chunk) => console.log('ignored', String(chunk)));
    });
  `,
};

export default c;
