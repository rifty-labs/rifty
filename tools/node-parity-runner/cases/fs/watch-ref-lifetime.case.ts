import type { ParityCase } from '../../src/types.ts';

/** A guest accessor on one handle must never run while another joins or leaves. */
export default {
  cwd: '/project',
  setup: { files: { 'project/a': '', 'project/b': '' } },
  code: `
    const fs = require('fs');
    const first = fs.watch('a', { persistent: false });
    let reads = 0;
    Object.defineProperty(first, '_refed', { get() { reads++; return false; } });
    const controller = new AbortController();
    const second = fs.watch('b', { persistent: false, signal: controller.signal });
    second.on('close', () => console.log('closed'));
    console.log('chain', second.ref().ref().unref().unref().ref() === second);
    controller.abort();
    second.close();
    console.log('after close', second.unref().ref() === second, 'reads', reads);
    first.close();
  `,
} satisfies ParityCase;
