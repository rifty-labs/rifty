/**
 * What programs put on the server objects or call under Node's private names: a `body` accessor on
 * `res` with its own `write`/`end` (Eleventy's dev server), plain fields on `req`, `res`, the socket
 * and the server, a wrapped `writeHead` (`on-headers`), `_header`/`_implicitHeader` (`compression`),
 * and `this` inside a `listen` callback.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    'use strict';
    const http = require('node:http');
    const net = require('node:net');
    const NAMES = ['body', 'controller', 'callbacks', 'detach', 'scheduled', 'noBody', 'needDrain', 'responsePromise',
      'resolveResp', 'queueSize', 'enqueue', 'finishBody', 'toResponse', 'bodyText', 'carry', 'release', 'activity', 'expire',
      'onIdle', 'finishMessage', 'state', 'options', 'port', 'request', 'response', 'data', 'handler', 'sockets', '_headers', '_ended', '_finished', '_destroyed'];
    const mark = (target) => NAMES.map((name) => { target[name] = 'guest'; return target[name] === 'guest'; }).every(Boolean);
    const say = (res, ...a) => res.end(a.join(' '));
    const routes = {
      '/fields': (req, res) => {
        const ok = [mark(req), mark(res), mark(req.socket), mark(server)];
        res.write('first ');
        setTimeout(() => say(res, 'last', ...ok), 5);
      },
      '/eleventy': (req, res) => {
        const { write, end } = res;
        Object.defineProperty(res, 'body', { get() { return this.cache; }, set(data) { this.cache = data; } });
        res.body = '';
        res.write = function (chunk) { this.body += chunk; return true; };
        res.end = function (chunk) {
          if (chunk) this.body += chunk;
          res.setHeader('content-length', Buffer.byteLength(this.body));
          res.write = write;
          res.end = end;
          res.end(this.body);
        };
        res.write('<p>page');
        res.end('</p>');
      },
      '/on-headers': (req, res) => {
        const { writeHead } = res;
        let calls = 0;
        res.writeHead = function (...args) {
          calls++;
          this.setHeader('x-late', args.join());
          return writeHead.apply(this, args);
        };
        res.statusCode = 201;
        res.write('a');
        res.write('b');
        say(res, calls);
      },
      '/end-only': (req, res) => {
        const { writeHead } = res;
        res.writeHead = function (...args) { this.setHeader('x-late', args.join()); return writeHead.apply(this, args); };
        res.end('body');
      },
      '/implicit': (req, res) => {
        const out = [res._header === null, res.headersSent];
        res.statusCode = 202;
        res._implicitHeader();
        out.push(typeof res._header, res._header.startsWith('HTTP/1.1 202 Accepted'), res.headersSent, res.statusMessage);
        for (const call of [() => res.setHeader('a', 'b'), () => res.writeHead(200), () => res._implicitHeader()])
          try { call(); out.push('no throw'); } catch (e) { out.push(e.code, e.message); }
        out.push(JSON.stringify(res.getHeaderNames()));
        say(res, ...out);
      },
      '/write-head': (req, res) => {
        res.writeHead(200, { 'x-a': '1' });
        say(res, res.headersSent, res.finished, JSON.stringify(res.getHeaders()));
      },
      '/head-list': (req, res) => {
        res.writeHead(200, 'Fine', ['x-late', '1', 'x-late', '2']);
        say(res, res.statusMessage, res.hasHeader('x-late'));
      },
      '/head-over-set': (req, res) => {
        const out = [];
        res.setHeader('x-late', 'set').setHeader('x-kept', 'k');
        for (const args of [[99], [1000], ['x'], [200, ['odd']]])
          try { res.writeHead(...args); out.push('no throw'); } catch (e) { out.push(e.name, e.code, e.message); }
        res.writeHead(200, { 'X-Late': 'head' });
        say(res, ...out, JSON.stringify(res.getHeaders()));
      },
      '/no-content': (req, res) => { res.writeHead(204, { 'x-late': 'y' }); res.end('dropped'); },
      '/not-modified': (req, res) => { res.setHeader('content-length', 5); res.statusCode = 304; res.end(); },
    };
    const server = http.createServer((req, res) => routes[req.url](req, res));
    const get = (path) => new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port: server.address().port, path, agent: false }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c)).on('end', () => {
          const { 'x-late': late, 'content-length': length, 'transfer-encoding': te } = res.headers;
          console.log(path, res.statusCode, late, length, te, body);
          resolve();
        });
      });
    });
    const listening = (target, name, ...args) => new Promise((resolve) => {
      target.listen(...args, function () {
        console.log('listen', name, this === target, typeof this.address().port);
        resolve();
      });
    });
    (async () => {
      await listening(server, 'http', 0);
      for (const path of Object.keys(routes)) await get(path);
      server.close();
      for (const [name, args] of [['port host', [0, '127.0.0.1']], ['options', [{ port: 0 }]], ['none', []]]) {
        const one = net.createServer();
        await listening(one, name, ...args);
        one.close(function () { console.log('close', name, this === one); });
      }
    })();
  `,
};

export default c;
