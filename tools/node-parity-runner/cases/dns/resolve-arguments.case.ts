import type { ParityCase } from '../../src/types.ts';

/**
 * `dns.resolve*`: names, lengths and what each refuses in the call. An answer needs a server, which the
 * runner does not ask: rifty's own is `builtins/dns-resolve.test.ts`.
 */
const c: ParityCase = {
  code: `
    const dns = require('node:dns');
    const done = () => {};
    const named = (from) => Object.keys(from).filter((key) => key.startsWith('resolve'));
    for (const from of [dns, dns.promises])
      for (const key of named(from)) console.log(key, from[key].name, from[key].length);
    console.log(require('node:dns/promises').resolveMx === dns.promises.resolveMx);
    const refused = (label, call) => {
      try { call(); console.log(label, 'asked'); } catch (error) { console.log(label, error.name, error.code, error.message); }
    };
    for (const key of named(dns)) {
      for (const args of [[], ['x'], ['x', 5], [1, done], ['x', { ttl: true }], ['x', { ttl: true }, 5], ['x', null]])
        refused(key + ' ' + JSON.stringify(args), () => dns[key](...args));
      for (const args of [[], [1], [null, 'A'], [{}, { ttl: true }]])
        refused('promise ' + key + ' ' + JSON.stringify(args), () => dns.promises[key](...args));
    }
    for (const type of ['Q', '', 'a', 'toString', '__proto__', '4', null, {}])
      for (const [label, from] of [['callback', dns], ['promise', dns.promises]])
        refused(label + ' type ' + JSON.stringify(type), () => from.resolve('x', type, done));
    for (const type of ['A', 'AAAA', 'ANY', 'CAA', 'CNAME', 'MX', 'NAPTR', 'NS', 'PTR', 'SOA', 'SRV', 'TLSA', 'TXT'])
      refused(type, () => dns.resolve(1, type, done));
    refused('no callback', () => dns.resolve('x', 'MX'));
  `,
};

export default c;
