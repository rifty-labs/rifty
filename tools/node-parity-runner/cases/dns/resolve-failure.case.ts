import type { ParityCase } from '../../src/types.ts';

/** How a program asks whether it is online (browser-sync: `resolve`), over a name no server has. */
const c: ParityCase = {
  code: `
    const dns = require('node:dns');
    const heard = (label) => (error, records) => console.log(label, error instanceof Error ? 'offline' : 'online', records);
    (async () => {
      for (const name of ['resolve', 'resolve4', 'resolveTxt']) {
        await new Promise((next) => {
          dns[name]('no.such.invalid', (...args) => { heard(name)(...args); next(); });
          console.log(name, 'asked');
        });
        await dns.promises[name]('no.such.invalid').then(() => console.log('online'), heard('promise ' + name));
      }
    })();
  `,
};

export default c;
