import type { ParityCase } from '../../src/types.ts';

/** `http.server.*` on `diagnostics_channel`: Sentry opens a request's span by the first of them. */
export default {
  kind: 'http',
  code: `
    const http = require('node:http');
    const { subscribe, unsubscribe } = require('node:diagnostics_channel');
    const START = 'http.server.request.start';
    const server = http.createServer((request, response) => {
      console.log('listener', request.url);
      response.on('finish', () => console.log('finish', request.url));
      request.resume().on('end', () => response.end('ok'));
    });
    const get = (path, method) => new Promise((done) => http.request(
      { host: '127.0.0.1', port: server.address().port, path, method, agent: false },
      (message) => message.on('end', done).resume()).end());
    server.listen(0, '127.0.0.1', async () => {
      await get('/before');
      const names = [START, 'http.server.response.created', 'http.server.response.finish'];
      const report = (message, given) => {
        const { request, response, socket } = message;
        console.log(given, Object.keys(message).join(), request.url, response.req === request,
          response.headersSent, response.writableFinished, response.socket === null);
        if (given === START) {
          response.on('socket', () => console.log('given its socket'));
          response.on('finish', () => console.log('finish, by the subscriber'));
        }
        if (socket) console.log(socket === request.socket, message.server === server);
        if (given === START && request.url === '/wrapped') {
          const { emit } = server;
          server.emit = function (event, ...args) {
            console.log('wrapped', event);
            server.emit = emit;
            return emit.call(this, event, ...args);
          };
        }
      };
      for (const name of names) subscribe(name, report);
      await get('/a');
      await get('/wrapped', 'POST');
      // The channels are the realm's; the runner gives the next row the same realm.
      for (const name of names) unsubscribe(name, report);
      await get('/after');
      server.close();
    });
  `,
} satisfies ParityCase;
