import type { ParityCase } from '../../src/types.ts';

/** `process.getActiveResourcesInfo()` names a UDP socket that holds the loop, and a name lookup under way. */
const c: ParityCase = {
  code: `
    const { getActiveResourcesInfo } = require('node:process'); // in-process the free process is the host's
    const dns = require('node:dns');
    const socket = require('node:dgram').createSocket('udp4');
    const show = (label) => console.log(label, getActiveResourcesInfo().filter((name) => /^UDP|InfoReq/.test(name)).join());
    const soon = () => new Promise((done) => setTimeout(done, 30));
    socket.send('x', 9, '127.0.0.1', async () => {
      show('sent');
      socket.unref();
      show('unref()ed');
      const held = setTimeout(() => {}, 1e6);
      dns.lookupService('127.0.0.1', 80, () => {});
      show('lookupService');
      const asked = dns.promises.lookupService('127.0.0.1', 80);
      show('and its promise');
      await asked;
      await soon();
      dns.lookup('localhost', () => {});
      show('lookup');
      await dns.promises.lookup('localhost');
      await soon();
      socket.ref();
      socket.close();
      await soon();
      show('closed');
      clearTimeout(held);
    });
  `,
};

export default c;
