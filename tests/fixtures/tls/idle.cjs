// Loads what stands on `node-crypto.wasm` and uses none of it: got's http2-wrapper has the first line.
const under = new (require('node:tls').TLSSocket)(new (require('node:stream').PassThrough)())
  ._handle._parentWrap.constructor;
const { createHash, X509Certificate, createPrivateKey } = require('node:crypto');
const { checkServerIdentity, DEFAULT_MIN_VERSION } = require('node:tls');
const https = require('node:https');
console.log(
  typeof under,
  X509Certificate.name,
  createPrivateKey.name,
  https.globalAgent.protocol,
  DEFAULT_MIN_VERSION,
);
console.log(
  createHash('sha256').update('a').digest('hex').slice(0, 8),
  checkServerIdentity('a', { subject: { CN: 'a' } }),
);
