import type { ParityCase } from '../../src/types.ts';

/** `node:tls` constants, and the check of a certificate's names, which needs no TLS. */
export default {
  kind: 'http',
  code: `
const tls = require('node:tls');
for (const [name, value] of Object.entries(tls)) if (typeof value === 'string' || typeof value === 'number') console.log(name, value);
console.log(tls.checkServerIdentity.name, tls.checkServerIdentity.length);
const check = (host, cert) => {
  try {
    const error = tls.checkServerIdentity(host, cert);
    return error && [error.name, error.code, error.message, error.reason, error.host, error.cert === cert].join(' | ');
  } catch (error) {
    return [error.name, error.code, error.message].join(' | ');
  }
};
const cn = (CN) => ({ subject: { CN } });
for (const [host, cert] of [
  ['a.com', cn('a.com')],
  ['A.com.', cn('a.com')],
  ['b.com', cn('a.com')],
  ['b.a.com', cn('*.a.com')],
  ['c.b.a.com', cn('*.a.com')],
  ['a.com', { subject: {} }],
  ['a.com', { subject: { CN: 'x' }, subjectaltname: 'DNS:a.com, DNS:*.b.com' }],
  ['x.b.com', { subject: {}, subjectaltname: 'DNS:a.com, DNS:*.b.com' }],
  ['y.com', { subject: {}, subjectaltname: 'DNS:a.com, DNS:*.b.com' }],
  ['127.0.0.1', { subject: {}, subjectaltname: 'IP Address:127.0.0.1' }],
  ['10.0.0.1', { subject: {}, subjectaltname: 'IP Address:127.0.0.1' }],
  ['::1', { subject: {}, subjectaltname: 'IP Address:0:0:0:0:0:0:0:1' }],
  ['fe80::1%eth0', { subject: {}, subjectaltname: 'IP Address:FE80:0:0:0:0:0:0:1' }],
  ['::ffff:1.2.3.4', { subject: {}, subjectaltname: 'IP Address:0:0:0:0:0:FFFF:102:304' }],
  ['a.com', { subject: {}, subjectaltname: 'DNS:"a.com\\\\u0000", URI:http://x' }],
  ['a.com', { subject: {}, subjectaltname: 'DNS:"a' }],
  ['a.com', {}],
])
  console.log(host, check(host, cert));
// As tests stub it; the runner's process goes on with its own.
const own = Object.getOwnPropertyDescriptor(globalThis, 'URL');
try {
  globalThis.URL = { createObjectURL() {} };
  console.log(check('::1', { subject: {}, subjectaltname: 'IP Address:0:0:0:0:0:0:0:1' }));
} finally {
  Object.defineProperty(globalThis, 'URL', own);
}
`,
} satisfies ParityCase;
