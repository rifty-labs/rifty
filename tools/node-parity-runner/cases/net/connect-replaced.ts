/** What an interceptor does first: its own `connect` stands on the prototype, and calls Node's. */
export const REPLACED = `
    const { Socket } = require('node:net');
    const { connect: own } = Socket.prototype;
    Socket.prototype.connect = function connect(...given) { return own.apply(this, given); };
`;
