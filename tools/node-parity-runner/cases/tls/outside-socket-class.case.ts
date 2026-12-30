import type { ParityCase } from '../../src/types.ts';

/** A socket to another machine, which rifty's page opens, is told from a plain one as Node's own. */
export default {
  kind: 'http',
  code: `
const tls = require('node:tls');
const net = require('node:net');
const https = require('node:https');
class Mine extends tls.TLSSocket {}
const say = (name, socket) =>
  console.log(name, socket instanceof tls.TLSSocket, socket instanceof Mine);
const connected = tls.connect(443, 'nowhere.invalid');
connected.on('error', () => {});
say('tls.connect', connected);
connected.destroy();
const request = https.get('https://nowhere.invalid/');
request.on('error', () => {});
request.on('socket', (socket) => {
  say('https', socket);
  request.destroy();
});
const plain = net.connect(80, 'nowhere.invalid');
plain.on('error', () => {});
say('net.connect', plain);
plain.destroy();
say('nothing', {});
console.log(connected instanceof net.Socket);
Object.defineProperty(tls.TLSSocket, Symbol.hasInstance, { value: () => 'mine' });
console.log(connected instanceof tls.TLSSocket, plain instanceof tls.TLSSocket);
`,
} satisfies ParityCase;
