import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'tty-keys',
  ttyKeys: [],
  code: `
    const w = require('tty').WriteStream(1);
    w.on('error', e => console.log('error ' + e.message));
    w.on('close', failed => console.log('close ' + failed));
    w.destroy(new Error('failure'));
    console.log('destroyed ' + w.destroyed);
    process.nextTick(() => console.log('tick'));
    queueMicrotask(() => console.log('microtask'));
    setImmediate(() => console.log('immediate'));
  `,
};

export default c;
