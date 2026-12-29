import type { ParityCase } from '../../src/types.ts';

// CLI capability checks must survive the WriteStream prototype shared with stdout/stderr.
// Declared: stdio's socket members are absent; the separate writer refuses them by name.
const c: ParityCase = {
  kind: 'tty-keys',
  ttyKeys: [],
  nodeDeclared: (out) =>
    out
      .replaceAll('object true number string', 'undefined false undefined string')
      .replace('writer object', 'writer tty.WriteStream._handle')
      .replace('subclass true', 'subclass tty.WriteStream.call'),
  code: `
    const { WriteStream } = require('node:tty');
    const { inspect, inherits } = require('node:util');
    for (const s of [process.stdout, process.stderr]) {
      if (s._handle && s._handle.setBlocking) s._handle.setBlocking(true);
      console.log([typeof s._handle, '_handle' in s, typeof s.bytesWritten, typeof inspect(s)].join(' '));
    }
    try { console.log('writer ' + typeof new WriteStream(1)._handle); }
    catch (e) { console.log('writer ' + e.feature); }
    function Writer(fd) { WriteStream.call(this, fd); }
    inherits(Writer, WriteStream);
    try { console.log('subclass ' + (new Writer(1).columns === process.stdout.columns)); }
    catch (e) { console.log('subclass ' + e.feature); }
  `,
};
export default c;
