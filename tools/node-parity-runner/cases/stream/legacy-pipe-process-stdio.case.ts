import type { ParityCase } from '../../src/types.ts';

// The legacy `Stream.prototype.pipe` (mute-stream, so Inquirer) leaves the process streams open too:
// it asks `_isStdio`.
export default {
  stdin: [],
  code: `
    const { Stream } = require('node:stream');
    const source = new Stream();
    source.pipe(process.stdout);
    source.emit('data', 'piped\\n');
    source.emit('end');
    source.emit('close');
    console.log(process.stdout._isStdio, process.stderr._isStdio);
    setTimeout(() => console.log('still open'), 5);
  `,
} satisfies ParityCase;
