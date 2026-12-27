import type { ParityCase } from '../../src/types.ts';
import { WASI_POLL_JS } from './poll-guest.ts';

// Clocks and fds of `poll_oneoff` as uvwasi answers them: which subscriptions are reported, in what
// order, and what may not be polled. stdin at EOF; stdout is a pipe.
const c: ParityCase = {
  stdin: [],
  setup: { files: { 'project/file.txt': 'x' } },
  cwd: '/project',
  code: `
    ${WASI_POLL_JS}
    const [path, length] = name('file.txt');
    const FD_READ_POLL = 2n | (1n << 27n);
    console.log('open', calls.path_open(3, 0, path, length, 0, FD_READ_POLL, 0n, 0, 9200));
    const file = view.getUint32(9200, true);
    calls.path_open(3, 0, path, length, 0, 2n, 0n, 0, 9200);
    const noPoll = view.getUint32(9200, true);
    const started = performance.now();
    const rows = {
      none: [],
      sleep: [{ clock: 1, ms: 40 }],
      'wall clock': [{ clock: 0, ms: 1 }],
      'cpu clock': [{ clock: 2, ms: 1 }],
      'earliest clock': [{ clock: 1, ms: 400 }, { clock: 1, ms: 1 }],
      'same time': [{ clock: 1, ms: 1 }, { clock: 1, ms: 1 }],
      'both due': [{ clock: 0, ms: 0 }, { clock: 1, ms: 0 }],
      write: [{ write: 1 }],
      'write both': [{ write: 1 }, { write: 2 }],
      'due clock wins': [{ write: 1 }, { clock: 1, ms: 0 }],
      'fd wins': [{ clock: 1, ms: 400 }, { write: 1 }],
      'past deadline, stdout': [{ clock: 0, until: 1 }, { write: 1 }],
      'stdout, past deadline': [{ write: 1 }, { clock: 1, until: 1 }],
      'past deadline, stdin': [{ clock: 1, until: 1 }, { read: 0 }],
      'stdin, past deadline': [{ read: 0 }, { clock: 0, until: 1 }],
      'read stdout': [{ read: 1 }, { clock: 1, ms: 5 }],
      'stdin at EOF': [{ read: 0 }, { clock: 1, ms: 5000 }],
      'stdin and stdout': [{ read: 0 }, { write: 1 }],
      file: [{ read: file }],
      'file and clock': [{ clock: 1, ms: 0 }, { read: file }],
      'file without the right': [{ read: noPoll }],
      directory: [{ read: 3 }],
      'bad type': [{ type: 7 }],
    };
    for (const [row, subscriptions] of Object.entries(rows)) {
      console.log(row, JSON.stringify(poll(subscriptions)));
      if (row === 'sleep') console.log('slept', performance.now() - started >= 39);
    }
  `,
};

export default c;
