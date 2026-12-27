import type { ParityCase } from '../../src/types.ts';

/** `_implicitHeader` renders the head: an agent puts its own in place to add a header last (http-cookie-agent). */
export default {
  kind: 'http',
  code: `
    const http = require('node:http');
    class CookieAgent extends http.Agent {
      addRequest(req, options) {
        const render = req._implicitHeader.bind(req);
        req._implicitHeader = () => {
          console.log('render', req.getHeader('x-a'), req.headersSent);
          req.setHeader('Cookie', 'sid=1');
          render();
        };
        super.addRequest(req, options);
      }
    }
    let arrived = 0;
    const server = http.createServer((req, res) => {
      arrived++;
      let body = '';
      req.on('data', (part) => { body += part; }).on('end', () => res.end([req.method, req.headers.cookie, req.headers['x-a'], body].join()));
    });
    server.listen(0, async () => {
      const agent = new CookieAgent();
      const { port } = server.address();
      for (const send of [
        (req) => req.end(),
        (req) => { req.write('a'); req.end('b'); },
        (req) => { req.flushHeaders(); req.flushHeaders(); req.end('c'); },
      ])
        await new Promise((resolve) => {
          const req = http.request({ port, agent, method: 'POST' }, (res) => {
            res.setEncoding('utf8').on('data', (text) => console.log(text)).on('end', resolve);
          });
          req.setHeader('x-a', '1');
          send(req);
          console.log('sent', req.headersSent, req.getHeader('cookie'));
        });
      arrived = 0;
      // A rendered head goes nowhere by itself: \`write\`, \`end\` and \`flushHeaders\` send it.
      const later = (run) => new Promise((resolve) => setTimeout(() => resolve(run()), 30));
      for (const [name, prepare, send] of [
        ['end later', (req) => req._implicitHeader(), (req) => req.end('late')],
        ['raw headers, end later', () => {}, (req) => req.end('late')],
        ['flush later', (req) => req._implicitHeader(), (req) => { req.flushHeaders(); req.end('late'); }],
        ['destroyed', (req) => req._implicitHeader(), (req) => { req.destroy(); }],
        ['raw headers, destroyed', () => {}, (req) => { req.destroy(); }],
        ['throws after', (req) => {
          const render = req._implicitHeader.bind(req);
          req._implicitHeader = () => { render(); throw new Error('no'); };
        }, (req) => { try { req.end('never'); } catch (error) { console.log(error.message); req.destroy(); } }],
      ]) {
        const headers = name.startsWith('raw') ? ['Host', 'localhost', 'Connection', 'close'] : {};
        await new Promise((resolve) => {
          const req = http.request({ port, method: 'POST', headers }, (res) => {
            res.setEncoding('utf8').on('data', (text) => console.log(name, text));
          });
          req.on('error', (error) => console.log(name, error.code)).on('close', resolve);
          prepare(req);
          later(() => send(req));
        });
        await later(() => console.log(name, 'arrived', arrived));
        arrived = 0;
      }
      server.close();
    });
  `,
} satisfies ParityCase;
