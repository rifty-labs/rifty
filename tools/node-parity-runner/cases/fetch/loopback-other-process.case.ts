/** `fetch` and `http.request` to a server in another process of the project: one exchange as in one. */
import type { ParityCase } from '../../src/types.ts';

const server = `
const http = require('node:http');
const log = (line) => process.send({ line });
let late;
let given = 0;
const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const server = http.createServer(async (req, res) => {
  const url = req.url;
  const headers = Object.fromEntries(['host', 'user-agent', 'cookie', 'origin', 'referer', 'date', 'te', 'dnt', 'sec-ch-ua', 'proxy-x', 'authorization', 'accept-encoding', 'content-length', 'transfer-encoding'].map((name) => [name, req.headers[name]]));
  if (url === '/echo') {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.writeHead(201, 'Made', { 'content-type': 'text/html', 'set-cookie': ['a=1', 'b=2'] });
    res.end('<html><head></head>' + JSON.stringify([req.method, headers, body]).replaceAll(String(server.address().port), 'PORT') + '</html>');
  } else if (url === '/duplex') {
    for await (const chunk of req) res.write(String(chunk).toUpperCase());
    res.end();
  } else if (url === '/endless') {
    const chunk = Buffer.alloc(1 << 20);
    let produced = 0;
    let open = true;
    const more = () => { while (open) { produced += 1; if (!res.write(chunk)) return; } };
    res.on('drain', more);
    res.on('close', () => { open = false; log('endless closed, bounded ' + (produced < 64)); });
    more();
  } else if (url === '/hang') {
    res.on('close', () => log('hang closed ' + res.writableEnded));
    log('hang');
  } else if (url === '/reset') {
    res.destroy();
  } else if (url === '/reset-body') {
    res.write('first');
    setTimeout(() => res.destroy(), 20);
  } else if (url === '/late') {
    late = res;
  } else if (url === '/answer-late') {
    res.end();
    setTimeout(() => late.end('late'), 50);
  } else if (url === '/busy') {
    res.end();
    setTimeout(block, 0, 1000);
  } else if (url === '/given-up') {
    res.on('close', () => { given++; });
  } else if (url === '/given') {
    res.end(String(given));
  } else if (url === '/closes') {
    const next = http.createServer().listen(0, () => {
      res.end(String(next.address().port));
      setTimeout(() => { block(1000); next.close(); }, 20);
    });
  } else {
    res.writeHead(302, { location: '/echo' });
    res.end();
  }
});
process.on('message', () => { server.close(); process.disconnect(); });
server.listen(0, () => process.send({ port: server.address().port }));
`;

const client = `
const http = require('node:http');
const base = 'http://localhost:' + process.argv[2];
const text = new TextDecoder();
const shown = (error) => [error.name, error.message, error.code].join(' ');
const row = async (name, run) => {
  try { console.log(name, JSON.stringify(await run())); }
  catch (error) { console.log(name, shown(error), error.cause && shown(error.cause)); }
};
const get = (path) => new Promise((resolve, reject) => {
  http.get(base + path, (res) => {
    let body = '';
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => resolve([res.statusCode, res.headers['set-cookie'], body]));
    res.on('error', reject);
  }).on('error', reject);
});
(async () => {
  await row('fetch', async () => {
    const answer = await fetch(base + '/echo', { method: 'POST', body: 'héllo', headers: {
      'user-agent': 'sdk/1', cookie: 'c=3', origin: 'http://o', referer: 'http://r', date: 'today', te: 'trailers', dnt: '1',
      'sec-ch-ua': 'x', 'proxy-x': 'y', authorization: 'Bearer z', 'accept-encoding': 'identity',
    } });
    return [answer.status, answer.statusText, answer.headers.getSetCookie(), await answer.text()];
  });
  await row('get', () => get('/echo'));
  await row('redirect', async () => { const answer = await fetch(base + '/moved'); return [answer.status, answer.redirected]; });
  await row('duplex', async () => {
    let upload;
    const body = new ReadableStream({ start: (controller) => { upload = controller; } });
    upload.enqueue(Buffer.from('a'));
    const reader = (await fetch(base + '/duplex', { method: 'POST', duplex: 'half', body })).body.getReader();
    const parts = [text.decode((await reader.read()).value)];
    upload.enqueue(Buffer.from('b'));
    parts.push(text.decode((await reader.read()).value));
    upload.close();
    parts.push((await reader.read()).done);
    return parts;
  });
  await row('one answer waited for, others done', async () => {
    const late = fetch(base + '/late');
    for (let i = 0; i < 4; i++) await (await fetch(base + '/echo')).text();
    await (await fetch(base + '/answer-late')).text();
    return (await late).text();
  });
  await row('a server busy for a second', async () => {
    await (await fetch(base + '/busy')).text();
    await new Promise((resolve) => setTimeout(resolve, 100));
    return [(await fetch(base + '/echo')).status, (await get('/echo'))[0]];
  });
  await row('given up while the server is busy', async () => {
    await (await fetch(base + '/busy')).text();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const error = await fetch(base + '/given-up', { signal: AbortSignal.timeout(100) }).catch((error) => error);
    for (let i = 0; i < 100; i++) {
      if (await (await fetch(base + '/given')).text() === '1') return [error.name, 'heard'];
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return [error.name, 'never heard'];
  });
  await row('a busy server closes', async () => {
    const port = await (await fetch(base + '/closes')).text();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fetch('http://localhost:' + port);
  });
  await row('endless', async () => {
    const reader = (await fetch(base + '/endless')).body.getReader();
    await reader.read();
    await reader.cancel();
    return 'cancelled';
  });
  await row('hang', () => fetch(base + '/hang', { signal: AbortSignal.timeout(100) }));
  await row('reset', () => fetch(base + '/reset'));
  await row('get reset', () => get('/reset'));
  await row('reset in the body', async () => (await fetch(base + '/reset-body')).text());
  // Nothing waits for this answer: the process ends.
  await fetch(base + '/echo');
})();
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  drainCapMs: 10_000,
  setup: { files: { 'server.cjs': server, 'client.cjs': client } },
  code: `
    const { fork } = require('node:child_process');
    const lines = [];
    let tries = 0;
    const server = fork('server.cjs');
    server.on('message', ({ port, line }) => {
      if (line) return void lines.push(line);
      const client = fork('client.cjs', [String(port)], { silent: true });
      let output = '';
      client.stdout.on('data', (chunk) => { output += chunk; });
      client.stderr.on('data', (chunk) => { output += chunk; });
      client.on('close', (code) => {
        console.log(output + 'client exit ' + code);
        const finish = () => {
          // Bounded: a row that failed shows as a diff.
          if (lines.length < 3 && tries++ < 400) return setTimeout(finish, 5);
          console.log(lines.sort().join('\\n'));
          server.send('stop');
        };
        finish();
      });
    });
    server.on('exit', (code) => console.log('server exit ' + code));
  `,
};

export default c;
