import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    // multicast-dns (bonjour-service, a dev server's mDNS) requires dgram at its top and makes a
    // socket only when asked to.
    const dgram = require('node:dgram');

    console.log('createSocket type', typeof dgram.createSocket);
    console.log('Socket type', typeof dgram.Socket);
    console.log('Socket name', dgram.Socket.name);
    console.log('_createSocketHandle type', typeof dgram._createSocketHandle);

    // The bare 'dgram' specifier resolves to the same module as 'node:dgram'.
    const bare = require('dgram');
    console.log('bare === node', bare === dgram ? 1 : 0);
    console.log('bare createSocket type', typeof bare.createSocket);
  `,
};

export default c;
