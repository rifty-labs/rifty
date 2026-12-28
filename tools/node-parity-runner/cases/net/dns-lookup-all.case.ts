import type { ParityCase } from '../../src/types.ts';

// `all`: a list, in the callback and in the promise. Addresses only: what `localhost` is differs by host.
const c: ParityCase = {
  code: `
const dns = require('node:dns');
const show = (...values) => console.log(JSON.stringify(values));
dns.lookup('127.0.0.1', { all: true }, (...first) => {
  show(...first);
  dns.lookup('::1', { all: true }, (...second) => {
    show(...second);
    dns.lookup('::1', { all: false }, async (...third) => {
      show(...third);
      show(await dns.promises.lookup('127.0.0.1', { all: true }), await dns.promises.lookup('127.0.0.1'));
    });
  });
});
`,
};
export default c;
