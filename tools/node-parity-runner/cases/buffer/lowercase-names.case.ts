import type { ParityCase } from '../../src/types.ts';

/** Node's second names of `Buffer` methods are the same functions: `readUint32BE` (Yarn 4 looks at
 * every file it runs with it), `toLocaleString`. */
export default {
  code: `
    const { Buffer } = require('node:buffer');
    const proto = Buffer.prototype;
    for (const key of Object.getOwnPropertyNames(proto).filter((key) => /Uint/.test(key)).sort())
      console.log(key, proto[key].name, proto[key] === proto[key.replace('Uint', 'UInt')]);
    const { value, ...flags } = Object.getOwnPropertyDescriptor(proto, 'readUint8');
    console.log(JSON.stringify(flags), proto.toLocaleString === proto.toString);
    const b = Buffer.alloc(8);
    console.log(b.writeUint32BE(0xcafebabe), b.readUint32BE(), b.readUint16LE(1), b.readUintBE(0, 3));
    console.log(b.writeBigUint64LE(5n), b.readBigUint64LE(), Buffer.from('hi').toLocaleString());
  `,
} satisfies ParityCase;
