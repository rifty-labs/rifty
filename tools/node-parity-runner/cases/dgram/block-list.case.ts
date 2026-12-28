import type { ParityCase } from '../../src/types.ts';

/** `sendBlockList`: the `net.BlockList` a socket asks before a datagram leaves. */
const c: ParityCase = {
  kind: 'http',
  code: `
    const { BlockList } = require('node:net');
    const sendBlockList = new BlockList();
    sendBlockList.addSubnet('127.0.0.0', 9);
    const socket = require('node:dgram').createSocket({ type: 'udp4', sendBlockList, receiveBlockList: new BlockList() });
    const said = (label, next) => (error, size) => { console.log(label, error?.code, error?.message, size); next(); };
    socket.send('x', 8125, '127.0.0.1', said('send', () =>
      socket.connect(8125, '127.0.0.1', said('connect', () =>
        socket.send('x', 8125, '127.200.0.1', said('not in it', () => socket.close()))))));
  `,
};

export default c;
