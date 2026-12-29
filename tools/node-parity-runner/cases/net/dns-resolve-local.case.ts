import type { ParityCase } from '../../src/types.ts';

// `localhost`, as the name server of a machine answers it (systemd-resolved).
export default {
  code: `
    const dns = require('node:dns');
    const told = (name, run) => {
      try { run(); console.log(name, 'returned'); } catch (e) { console.log(name, e.name, e.code, e.message); }
    };
    const cb = () => console.log('never');
    (async () => {
      for (const from of [dns, dns.promises])
        for (const key of ['resolve4', 'resolve6']) console.log(key, from[key].name, from[key].length);
      for (const args of [[], [5, cb], [5], ['localhost'], ['localhost', {}, 5], ['localhost', cb, undefined]])
        told('resolve4 ' + args.length, () => dns.resolve4(...args));
      told('promise of a number', () => dns.promises.resolve4(5));
      for (const type of ['A', 'AAAA'])
        console.log(type, await dns.promises.resolve('localhost', type), await new Promise((ok) => dns.resolve('localhost', type, (...args) => ok(args))));
      console.log(await dns.promises.resolve('localhost'), await new Promise((ok) => dns.resolve('localhost', (...args) => ok(args))));
      for (const key of ['resolve4', 'resolve6']) {
        for (const options of [[], [{ ttl: true }], [{}], [null], ['x']]) {
          const heard = await new Promise((ok) => {
            let returned = false;
            dns[key]('localhost', ...options, (...args) => ok([returned, ...args]));
            returned = true;
          });
          console.log(key, JSON.stringify(heard), JSON.stringify(await dns.promises[key]('localhost', ...options)));
        }
      }
    })();
  `,
} satisfies ParityCase;
