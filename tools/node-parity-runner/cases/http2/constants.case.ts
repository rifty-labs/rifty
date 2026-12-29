import type { ParityCase } from '../../src/types.ts';

/** Every name, value and their order, those not enumerated too; what a program can do with the object and its place. */
const c: ParityCase = {
  code: `
    'use strict';
    const { MessageChannel } = require('node:worker_threads');
    const http2 = require('node:http2');
    const { constants } = http2;
    for (const name of Reflect.ownKeys(constants)) {
      const { value, writable, enumerable, configurable } = Object.getOwnPropertyDescriptor(constants, name);
      console.log(name, typeof value, value, writable, enumerable, configurable);
    }
    console.log(Object.keys(constants).length, Object.getPrototypeOf(constants) === Object.prototype);
    console.log(Object.isExtensible(constants), require('util').types.isProxy(constants));
    const refused = (step) => {
      try {
        step();
        console.log('done');
      } catch (error) {
        console.log(error.name, error.message);
      }
    };
    refused(() => { constants.NGHTTP2_NO_ERROR = 5; });
    refused(() => { delete constants.NGHTTP2_NO_ERROR; });
    refused(() => { constants.own = 1; });
    console.log(constants.own, delete constants.own);
    console.log(Object.keys(structuredClone(constants)).length, JSON.stringify(constants).length);
    console.log(Object.keys(http2).join());
    const place = Object.getOwnPropertyDescriptor(http2, 'constants');
    console.log(place.writable, place.enumerable, place.configurable);
    console.log(require('http2').constants === constants);
    import('node:http2').then((all) => {
      console.log(all.constants === constants, all.default === http2);
      http2.constants = { mine: 1 };
      console.log(require('http2').constants, all.constants === constants);
      require('module').syncBuiltinESMExports();
      console.log(all.constants);
      // The next case may share this realm.
      http2.constants = constants;
      require('module').syncBuiltinESMExports();
      const { port1, port2 } = new MessageChannel();
      port2.on('message', (got) => {
        console.log(Object.keys(got).length, got.HTTP2_HEADER_PATH);
        port1.close();
      });
      port1.postMessage(constants);
    });
  `,
};

export default c;
