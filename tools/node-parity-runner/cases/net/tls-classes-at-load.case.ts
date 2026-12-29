import type { ParityCase } from '../../src/types.ts';

/** What http2-wrapper (got, Docusaurus) and tls-wrapping agents read of `tls` while they load. */
export default {
  kind: 'http',
  code: `
const tls = require('node:tls');
const { PassThrough, Duplex } = require('node:stream');
for (const name of ['TLSSocket', 'Server']) console.log(name, tls[name].name, typeof tls[name].prototype);
class Mine extends tls.TLSSocket {}
console.log(Object.getPrototypeOf(Mine) === tls.TLSSocket, {} instanceof tls.TLSSocket);
const socket = new tls.TLSSocket(new PassThrough());
console.log(socket instanceof tls.TLSSocket, socket instanceof Duplex);
console.log(socket.encrypted, socket.authorized, socket.authorizationError, socket.connecting, socket.destroyed);
const JSStreamSocket = socket._handle._parentWrap.constructor;
console.log(socket._handle.constructor.name, JSStreamSocket.name, typeof JSStreamSocket);
socket.on('close', () => {
  console.log('close', socket.destroyed);
  for (const name of ['getProtocol', 'getCipher', 'getPeerCertificate', 'getSession', 'isSessionReused']) console.log(name, socket[name]());
});
socket.destroy();
`,
} satisfies ParityCase;
