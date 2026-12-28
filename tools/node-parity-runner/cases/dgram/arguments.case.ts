import type { ParityCase } from '../../src/types.ts';

/** What `node:dgram` checks before a datagram leaves, and what a socket answers without a peer. */
const c: ParityCase = {
  stdin: [],
  code: `
    const dgram = require('node:dgram');
    const { inspect } = require('node:util');
    const said = (label, run) => {
      try { const value = run(); console.log(label, value instanceof dgram.Socket ? 'a socket' : value); }
      catch (e) { console.log(label, e.name, e.code, e.errno, e.syscall, e.message); }
    };
    for (const options of [undefined, null, 'udp5', {}, { type: 'udp4', lookup: 5 }, { type: 'udp4', signal: 5 }, { type: 'udp4', recvBufferSize: -1 },
      { type: 'udp4', sendBufferSize: 'x' }, { type: 'udp4', sendBlockList: {} }, { type: 'udp6', receiveBlockList: 1 }, 'udp6', { type: 'udp4' }])
      said('createSocket ' + inspect(options), () => dgram.createSocket(options));
    const calls = [
      ['send'], ['send', 5], ['send', 'x'], ['send', 'x', 0], ['send', 'x', 70000], ['send', 'x', 'p'], ['send', 'x', 8125, 5], ['send', ['a', 5], 8125],
      ['send', Buffer.from('abcdef'), 5, 9, 8125], ['send', Buffer.from('abcdef'), 9, 0, 8125], ['sendto', 'x', 0], ['sendto', 'x', 0, 1, 8125],
      ['connect'], ['connect', 0], ['connect', 8125, 5], ['disconnect'], ['remoteAddress'], ['address'],
      ['setBroadcast', true], ['setTTL', 0], ['setTTL', 64], ['setTTL', 256], ['setTTL', 1.5], ['setTTL', 'a'],
      ['setMulticastTTL', 0], ['setMulticastTTL', -2], ['setMulticastTTL', 256], ['setMulticastTTL'], ['setMulticastLoopback', true],
      ['setMulticastInterface'], ['addMembership'], ['dropMembership'], ['addSourceSpecificMembership'], ['dropSourceSpecificMembership', '1.1.1.1'],
      ['setRecvBufferSize', -1], ['setSendBufferSize', 'x'], ['getSendQueueSize'], ['getSendQueueCount'], ['ref'], ['unref'],
    ];
    for (const [method, ...args] of calls) said(method + ' ' + inspect(args), () => dgram.createSocket('udp4')[method](...args));

    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    socket.send('x', 8125, () => {
      for (const [method, ...args] of [['setBroadcast', true], ['setTTL', 0], ['setTTL', 64], ['setTTL', 1.5], ['setMulticastTTL', 255], ['setMulticastLoopback', false],
        ['connect', 70000], ['bind', 5000], ['_healthCheck']]) said('bound ' + method, () => socket[method](...args));
      console.log(inspect(socket, { depth: 0 }).replace(/(async_id_symbol\\)[^:]*: )\\d+/, '$1N'));
      console.log(Object.getOwnPropertyNames(dgram.Socket.prototype).join(), dgram.Socket.prototype instanceof require('events'));
      socket.close();
      for (const [method, ...args] of [['address'], ['close'], ['bind'], ['send', 'x', 8125], ['ref'], ['remoteAddress'], ['setTTL', 3]])
        said('closed ' + method, () => socket[method](...args));
      named();
    });
    // The socket's own lookup.
    const asked = [];
    const lookup = (host, family, callback) => { asked.push([host, family]); process.nextTick(callback, null, '127.0.0.1', 4); };
    const named = () => { const socket = dgram.createSocket({ type: 'udp4', lookup });
    socket.send('x', 8125, 'metrics.example', (error, size) => { console.log(asked, error, size); socket.close(); }); };
  `,
};

export default c;
