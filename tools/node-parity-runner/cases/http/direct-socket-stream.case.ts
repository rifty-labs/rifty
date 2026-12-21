import type { ParityCase } from '../../src/types.ts';

// An agent supplies its own net.connect socket. The client closes it after the response.
const c: ParityCase = {
  kind: 'http',
  // ADR-0600, #790 9dd45b034. A data listener sees no raw TCP bytes.
  // The response body, lifecycle and listener registration still have to work.
  nodeDeclared(stdout) {
    if (!stdout.includes('raw true')) throw new Error('Node did not deliver response bytes');
    return stdout.replace('raw true', 'raw false');
  },
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const { Duplex, finished } = require('node:stream');
    const server = http.createServer((req, res) => res.end('reply'));
    server.listen(0, () => {
      class Agent extends http.Agent {
        createConnection(options) {
          const socket = net.connect(options);
          console.log('stream', socket instanceof Duplex, socket.read(0));
          socket.once('connect', () => console.log('connected', socket.connecting, socket.read(0)));
          let raw = false;
          socket.once('connect', () => socket.on('data', () => { raw = true; }));
          socket.once('end', () => console.log('end'));
          socket.once('finish', () => console.log('finish'));
          finished(socket, (err) => console.log('finished', err?.code));
          socket.once('close', hadError => {
            console.log('raw', raw);
            console.log('close', hadError, socket.destroyed, socket.writableFinished, socket.readableEnded);
            server.close();
          });
          return socket;
        }
      }
      http.get({host: '127.0.0.1', port: server.address().port, agent: new Agent()}, res => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => console.log('response', body));
      });
    });
  `,
};

export default c;
