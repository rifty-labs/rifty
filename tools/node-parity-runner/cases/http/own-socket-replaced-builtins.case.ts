/** The parser and the client of a program's own socket, first used after it replaced built-ins. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  patchesSharedRealm: true,
  code: `
    const http = require('http');
    const { Duplex } = require('stream');
    const answer = 'HTTP/1.1 200 OK\\r\\nA: 1\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n2\\r\\nhi\\r\\n0\\r\\nT: 2\\r\\n\\r\\n';
    let sent = '';
    const socket = new Duplex({ read() {}, write(chunk, encoding, done) { sent += chunk; done(); if (sent.endsWith('body')) this.push(answer); } });
    const saved = [];
    const replace = (holder, name) => { const d = Object.getOwnPropertyDescriptor(holder, name); saved.push([holder, name, d]); Object.defineProperty(holder, name, { configurable: true, writable: true, value() { throw new Error('replaced ' + name); } }); };
    replace(globalThis, 'TextDecoder');
    replace(globalThis, 'FinalizationRegistry');
    replace(WebAssembly, 'Instance');
    replace(WebAssembly, 'Module');
    replace(Array.prototype, 'includes');
    replace(Array.prototype, 'join');
    replace(ArrayBuffer.prototype, 'slice');
    replace(Uint8Array.prototype.__proto__, 'slice');
    const req = http.request({ host: 'any.example', method: 'POST', createConnection: () => socket });
    req.on('error', (error) => { for (const [holder, name, d] of saved) Object.defineProperty(holder, name, d); console.log('error ' + error.message); });
    req.on('response', (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        for (const [holder, name, d] of saved) Object.defineProperty(holder, name, d);
        console.log(res.statusCode, res.headers.a, text, JSON.stringify(res.trailers), JSON.stringify(sent));
      });
    });
    req.end('body');
  `,
};

export default c;
