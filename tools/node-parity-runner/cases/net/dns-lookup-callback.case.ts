import type { ParityCase } from '../../src/types.ts';

// `dns.lookup` answers after the call returned. A callback that throws: `process/callback-throw-uncaught-child`.
const c: ParityCase = {
  code: `
const dns = require('node:dns');
const ask = (name) => new Promise((answered) => {
  let called = false;
  dns.lookup(name, (...answer) => { called = true; console.log(name, 'called back', answer[0]); answered(); });
  console.log(name, 'inside the call', called);
});
ask('127.0.0.1').then(() => ask('::1')).then(() => ask('localhost'));
`,
};
export default c;
