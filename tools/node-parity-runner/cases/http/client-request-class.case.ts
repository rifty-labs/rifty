/** `http.ClientRequest`: a request made with it, what is an instance, and a function over it (`util.inherits`). */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('http');
    const util = require('util');
    const { Duplex, Stream, Writable } = require('stream');
    const { ClientRequest, OutgoingMessage } = http;
    console.log(ClientRequest.name, ClientRequest.length, Object.getPrototypeOf(ClientRequest) === OutgoingMessage, Object.getPrototypeOf(ClientRequest.prototype) === OutgoingMessage.prototype, ClientRequest.prototype.constructor === ClientRequest);
    const server = http.createServer((req, res) => res.end(req.method + ' ' + req.url + ' ' + req.headers.a));
    const ended = (req) => new Promise((resolve) => req.on('error', (error) => resolve(error.message)).on('close', resolve));
    server.listen(0, async () => {
      const { port } = server.address();
      const show = (name) => async (res) => { let text = ''; for await (const chunk of res) text += chunk; console.log(name, res.statusCode, text); };
      const url = 'http://127.0.0.1:' + port + '/url';
      const made = [
        new ClientRequest(url, show('url')),
        new ClientRequest(new URL(url), { headers: { a: 'b' }, method: 'PUT' }, show('url, options')),
        new ClientRequest({ port, path: '/options' }, show('options')),
        new (new Proxy(ClientRequest, {}))({ port, path: '/proxy' }, show('proxy')),
        new (new Proxy(ClientRequest, { construct: (target, args) => Reflect.construct(target, [{ port, path: '/trap' }, args[1]]) }))('x', show('trap')),
        http.request(url, show('request')),
      ];
      for (const req of made) {
        console.log(req instanceof ClientRequest, req instanceof new Proxy(ClientRequest, {}), req.agent === http.globalAgent);
        console.log(req instanceof OutgoingMessage, req instanceof Stream, req instanceof Writable, req instanceof http.ServerResponse);
        req.end();
        await ended(req);
      }
      server.close();
      console.log(server instanceof ClientRequest, new OutgoingMessage() instanceof ClientRequest, {} instanceof ClientRequest, null instanceof ClientRequest);
      for (const bad of [[{ protocol: 'ftp:' }], [{ path: 'a b' }], [{ agent: 1 }], ['no url']])
        try { new ClientRequest(...bad); } catch (error) { console.log(error.name, error.code); }

      function Mine(...args) { OutgoingMessage.call(this); this.args = args; }
      util.inherits(Mine, ClientRequest);
      http.ClientRequest = Mine;
      const mine = new http.ClientRequest('a', 1);
      http.ClientRequest = ClientRequest;
      mine.setHeader('X-A', ['1', '2']);
      console.log(mine.args.join(), mine instanceof ClientRequest, mine instanceof Mine, mine.getHeader('x-a'), mine.hasHeader('X-a'), mine.headersSent, mine.writableEnded, util.types.isProxy(mine));
      const ending = new Mine();
      Object.assign(ending, { method: 'POST', path: '/m' });
      ending.setHeader('X-A', 1);
      ending.end('body');
      console.log(JSON.stringify(ending._header), ending.headersSent, ending.writableEnded);
      try { ending._implicitHeader(); } catch (error) { console.log(error.code, error.message); }
      class Sub extends ClientRequest {}
      console.log(made[0] instanceof Sub, Object.create(Sub.prototype) instanceof ClientRequest);
    });
  `,
};

export default c;
