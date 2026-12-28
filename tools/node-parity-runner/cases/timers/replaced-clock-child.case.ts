import type { ParityCase } from '../../src/types.ts';
import { WASI_POLL_JS } from '../wasi/poll-guest.ts';

// A process that waits for another one's answer, or for its input, asks no clock of the program's.
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  patchesSharedRealm: true,
  setup: {
    files: {
      'file.txt': 'content',
      'child.cjs': `
        ${WASI_POLL_JS}
        const fs = require('node:fs');
        performance.now = () => { throw new Error('the fake clock'); };
        const tell = (name, run) => { try { console.log(name, run()); } catch (error) { console.log(name, error.message); } };
        tell('readFileSync', () => fs.readFileSync('file.txt', 'utf8'));
        tell('execSync', () => require('node:child_process').execSync('sleep 0.05; echo slept', { encoding: 'utf8', timeout: 5000 }).trim());
        tell('poll of an open stdin', () => JSON.stringify(poll([{ read: 0 }, { clock: 1, ms: 40 }])));
        process.exit();
      `,
    },
  },
  code: `
    const child = require('node:child_process').spawn(process.execPath, ['child.cjs'], { stdio: ['pipe', 'inherit', 'inherit'] });
    child.on('close', (code, signal) => console.log('child', code, signal));
  `,
} satisfies ParityCase;
