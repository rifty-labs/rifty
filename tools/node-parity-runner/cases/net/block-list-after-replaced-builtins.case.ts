import type { ParityCase } from '../../src/types.ts';

/** `node-sockets.js` is read at the first use, which comes after the program replaced `URL` and `Object.defineProperty`. */
export default {
  kind: 'http',
  patchesSharedRealm: true,
  code: `
    const net = require('node:net');
    const { defineProperty } = Object;
    const { decode } = TextDecoder.prototype;
    const { URL } = globalThis;
    const fail = (name) => () => { throw Error(name); };
    let said;
    TextDecoder.prototype.decode = fail('decode');
    globalThis.URL = { createObjectURL() {} }; // a test's stub
    Object.defineProperty = fail('defineProperty');
    try {
      const list = new net.BlockList();
      list.addSubnet('10.0.0.0', 8);
      said = [list.check('10.1.2.3'), list.check('11.1.2.3')].join();
    } catch (error) {
      said = error.message;
    } finally {
      Object.defineProperty = defineProperty;
      TextDecoder.prototype.decode = decode;
      globalThis.URL = URL;
    }
    console.log(said);
  `,
} satisfies ParityCase;
