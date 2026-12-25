/** `fetch` to a server of the same program: what the server sees and what the program gets back. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  nodeFetch: true,
  code: `
    const http = require('node:http');
    const zlib = require('node:zlib');
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const url = new URL(req.url, 'http://x');
        const answer = routes[url.pathname];
        if (answer) return answer(req, res, url);
        const headers = Object.entries(req.headers).sort(([a], [b]) => (a < b ? -1 : 1));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify([req.method, req.url, Object.fromEntries(headers), Buffer.concat(chunks).toString()]));
      });
    });
    const routes = {
      '/status': (req, res, url) => {
        res.writeHead(Number(url.searchParams.get('code')), 'As told', { 'x-a': '1', location: '/echo' });
        res.end();
      },
      '/redirect': (req, res, url) => {
        res.writeHead(Number(url.searchParams.get('code')), { location: url.searchParams.get('to') });
        res.end('moved');
      },
      '/cookies': (req, res) => {
        res.setHeader('set-cookie', ['a=1; Path=/', 'b=2']);
        res.end();
      },
      '/gzip': (req, res) => {
        res.setHeader('content-encoding', 'gzip');
        res.end(zlib.gzipSync('packed '.repeat(10)));
      },
      '/deflate': (req, res) => {
        res.setHeader('content-encoding', 'deflate');
        res.end(zlib.deflateSync('packed '.repeat(10)));
      },
    };
    server.listen(0, async () => {
      const { port } = server.address();
      const base = 'http://localhost:' + port;
      const shown = (value) => JSON.stringify(value).replaceAll(String(port), 'PORT');
      const row = async (name, run) => {
        try {
          console.log(name, shown(await run()));
        } catch (error) {
          console.log(name, error.name, error.message, error.cause && error.cause.message);
        }
      };
      const echo = async (init, path = '/echo') => (await fetch(base + path, init)).json();
      for (const host of ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'])
        await row(host, async () => (await fetch('http://' + host + ':' + port + '/host')).json());
      await row('defaults', () => echo());
      await row('a path of two slashes', () => echo({}, '//127.0.0.1:1/x'));
      await row('own headers', () => echo({ headers: {
        'user-agent': 'sdk/1', cookie: 'a=1', 'accept-encoding': 'identity', connection: 'close',
        origin: 'http://o', referer: 'http://r', date: 'today', te: 'trailers', dnt: '1', 'x-two': 'a, b',
        'sec-ch-ua': 'x', 'proxy-x': 'y', authorization: 'Bearer z', accept: 'text/x', 'accept-language': 'ru',
      } }));
      await row('head', async () => {
        const answer = await fetch(base + '/echo', { method: 'HEAD' });
        return [answer.status, answer.headers.get('content-type'), await answer.text()];
      });
      await row('json', () => echo({ method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":"é"}' }));
      await row('empty post', () => echo({ method: 'POST' }));
      await row('params', () => echo({ method: 'PUT', body: new URLSearchParams({ q: 'a b' }) }));
      await row('blob', () => echo({ method: 'PATCH', body: new Blob(['bl', 'ob'], { type: 'text/b' }) }));
      await row('bytes', () => echo({ method: 'DELETE', body: new Uint8Array([104, 105]) }));
      await row('form', async () => {
        const form = new FormData();
        form.set('field', 'value');
        form.set('file', new File(['content'], 'f.txt', { type: 'text/plain' }));
        const [method, , headers, body] = await echo({ method: 'POST', body: form });
        const boundary = headers['content-type'].split('boundary=')[1];
        return [method, headers['content-length'] === String(Buffer.byteLength(body)), body.replaceAll(boundary, 'B')];
      });
      await row('stream', () => echo({
        method: 'POST',
        duplex: 'half',
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.from('one '));
            controller.enqueue(Buffer.from('two'));
            controller.close();
          },
        }),
      }));
      await row('empty stream', () => echo({
        method: 'POST',
        duplex: 'half',
        body: new ReadableStream({ start: (controller) => controller.close() }),
      }));
      await row('Request', async () => (await fetch(new Request(base + '/r?a=1#hash', { method: 'POST', body: 'x' }))).json());
      for (const code of [200, 204, 304, 404, 500])
        await row('status ' + code, async () => {
          const answer = await fetch(base + '/status?code=' + code);
          return [answer.status, answer.statusText, answer.ok, answer.headers.get('x-a'), answer.body === null, await answer.text()];
        });
      await row('response', async () => {
        const answer = await fetch(base + '/echo?q#h');
        return [answer.url, answer.type, answer.redirected, answer.headers.get('content-type')];
      });
      await row('cookies', async () => (await fetch(base + '/cookies')).headers.getSetCookie());
      for (const coding of ['gzip', 'deflate'])
        await row(coding, async () => {
          const answer = await fetch(base + '/' + coding);
          return [answer.headers.get('content-encoding'), await answer.text()];
        });
      const to = (code, target, init) => fetch(base + '/redirect?code=' + code + '&to=' + encodeURIComponent(target), init);
      const upload = { method: 'POST', body: 'x', headers: { 'content-type': 'a/b', authorization: 'k' } };
      for (const code of [301, 302, 303, 307, 308])
        await row('redirect ' + code, async () => {
          const answer = await to(code, '/echo', upload);
          return [answer.url, answer.redirected, await answer.json()];
        });
      await row('redirect to another origin', async () => {
        const [, , headers] = await (await to(307, 'http://127.0.0.1:' + port + '/echo', upload)).json();
        return [headers.host, headers.authorization, headers['content-type']];
      });
      await row('redirect manual', async () => {
        const answer = await to(302, '/echo', { redirect: 'manual' });
        return [answer.status, answer.headers.get('location'), answer.type, await answer.text()];
      });
      await row('redirect error', () => to(302, '/echo', { redirect: 'error' }));
      await row('redirect loop', () => to(302, base + '/status?code=302&'.concat('x=1'), {}).then((r) => r.status));
      await row('redirect 307 of a stream', () => to(307, '/echo', {
        method: 'POST',
        duplex: 'half',
        body: new ReadableStream({ start(c) { c.enqueue(Buffer.from('s')); c.close(); } }),
      }));
      server.close();
      // Below \`listen(0)\` and \`cases/http/dead-port.ts\`.
      const fixed = 'http://localhost:10473';
      for (const [name, get] of [
        ['fetch', async () => (await fetch(fixed)).text()],
        ['http.get', () => new Promise((resolve, reject) => {
          http.get(fixed, (res) => {
            let body = '';
            res.on('data', (chunk) => { body += chunk; }).on('end', () => resolve(body));
          }).on('error', reject);
        })],
      ])
        await row(name + ' in the turn of listen()', async () => {
          const next = http.createServer((req, res) => res.end('served')).listen(10473);
          try { return await get(); } finally { await new Promise((resolve) => next.close(resolve)); }
        });
    });
  `,
};

export default c;
