import type { ParityCase } from '../../src/types.ts';

// `dns.lookup` answers after the call returned, once: a callback that throws is not called again.
const c: ParityCase = {
  code: `
const dns = require('node:dns');
const ask = (name) => new Promise((answered) => {
  let called = false;
  dns.lookup(name, (...answer) => { called = true; console.log(name, 'called back', answer[0]); answered(); });
  console.log(name, 'inside the call', called);
});
let calls = 0;
process.on('uncaughtException', (error) => console.log('uncaught', error.message, calls));
ask('127.0.0.1').then(() => ask('::1')).then(() => ask('localhost')).then(() =>
  dns.lookup('127.0.0.1', (error, address) => { calls++; throw new Error('from ' + address + ' ' + error); }));
`,
};
export default c;
