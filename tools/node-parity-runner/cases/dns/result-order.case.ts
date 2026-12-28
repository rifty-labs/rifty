import type { ParityCase } from '../../src/types.ts';

/**
 * The order of addresses, a program's default and a call's own, and `ADDRCONFIG`. Which addresses
 * `localhost` has is the hosts file's; that the order asked for holds, and the first is the one answered, is Node's.
 */
const c: ParityCase = {
  code: `
    const dns = require('node:dns');
    const { lookup } = dns.promises;
    const inOrder = (order, list) => {
      const rank = { verbatim: () => 0, ipv4first: (a) => a.family, ipv6first: (a) => -a.family }[order];
      return JSON.stringify(list) === JSON.stringify([...list].sort((a, b) => rank(a) - rank(b)));
    };
    (async () => {
      for (const standing of ['verbatim', 'ipv4first', 'ipv6first']) {
        dns.setDefaultResultOrder(standing);
        for (const [order, own] of [[standing, {}], ['ipv4first', { order: 'ipv4first' }], ['ipv6first', { order: 'ipv6first' }], ['ipv4first', { verbatim: false }], ['ipv6first', { verbatim: false, order: 'ipv6first' }]]) {
          const all = await lookup('localhost', { ...own, all: true });
          const [address, family] = await new Promise((done) => dns.lookup('localhost', own, (_, ...found) => done(found)));
          console.log(standing, JSON.stringify(own), all.length > 0, inOrder(order, all), address === all[0].address, family === all[0].family);
          console.log(await lookup('localhost', { ...own, family: 4 }), await lookup('::1', { ...own, all: true }));
        }
      }
      for (const options of [{ hints: dns.ADDRCONFIG, family: 4 }, { hints: dns.ADDRCONFIG | dns.V4MAPPED, family: 4 }])
        console.log(await lookup('localhost', options), await lookup('127.0.0.1', options));
      dns.setDefaultResultOrder('verbatim'); // the next case of this realm
    })();
  `,
};

export default c;
