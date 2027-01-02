// One line per request: what its server was asked, and what the client got back.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';

// `own`: a server of this process, `other`: of a child, or the origin of one outside.
const mode = process.argv[2] ?? 'own';
let host = 'localhost';
let port;
let rawPort;
let stop = () => {};
if (mode === 'other') {
  const child = fork('server.mjs', ['serve'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  [[port, rawPort]] = await once(child, 'message');
  stop = () => child.kill();
} else if (mode === 'own') {
  const { raw, server } = await import('./server.mjs');
  await once(server.listen(0), 'listening');
  await once(raw.listen(0), 'listening');
  port = server.address().port;
  rawPort = raw.address().port;
  stop = () => {
    server.closeAllConnections();
    server.close();
    raw.close();
  };
} else ({ hostname: host, port } = new URL(mode));
const outside = !['own', 'other'].includes(mode);

const say = (name, told) =>
  console.log(
    `${name} => ${told}`
      .replaceAll(`:${port}`, ':PORT')
      .replaceAll(`:${rawPort}`, ':PORT')
      .replaceAll(/Date: [^\\]*(\\r\\n)/g, ''),
  );
const errorOf = ({ name, code, message }) =>
  [name, code, message.split('\n')[0].replace(/ \(.*/, '')].filter(Boolean).join(' ');

async function ask(
  name,
  {
    act,
    limit = 2_000,
    onContinue,
    onInformation,
    body,
    write,
    parts,
    flushed,
    held,
    ...options
  } = {},
) {
  if (outside && !/^(path|method|body|status|expect)/.test(name)) return;
  const told = await new Promise((done) => {
    const notes = [];
    let req;
    const over = (last) => {
      clearTimeout(late);
      done([...notes, last].join(' ; '));
    };
    const late = setTimeout(() => {
      over('hangs');
      req?.destroy();
    }, limit);
    try {
      const doing = JSON.stringify({ ...act, outside });
      const headers = Array.isArray(options.headers)
        ? options.headers
        : { ...options.headers, ...((act || outside) && { 'x-do': doing }) };
      const asked = { host, port, agent: false, path: '/', ...options, headers };
      req = http.request(asked, (res) => {
        if (held) req.end();
        let text = '';
        res.setEncoding('latin1').on('data', (part) => {
          text += part;
        });
        res.on('error', (error) => notes.push(`response ${errorOf(error)}`));
        res.on('close', () => {
          const raw = [];
          for (let i = 0; i < res.rawHeaders.length; i += 2)
            if (!/^date$/i.test(res.rawHeaders[i]))
              raw.push(`${res.rawHeaders[i]}=${res.rawHeaders[i + 1]}`);
          const trailers = Object.entries(res.trailers).join('|');
          const shown = act && !outside ? raw.join('|') : '';
          const parts = [res.statusCode, JSON.stringify(res.statusMessage), shown];
          over([...parts, JSON.stringify(text), trailers].filter(Boolean).join(' '));
        });
      });
      req.on('information', ({ statusCode, headers: { location = '' } }) => {
        notes.push(`information ${statusCode} ${location}`.trim());
        if (onInformation && statusCode === 100) req.end(body);
      });
      req.on('upgrade', (res, socket) => {
        socket.destroy();
        over(`upgrade ${res.statusCode}`);
      });
      if (!onInformation)
        req.on('continue', () => {
          notes.push('continue');
          if (onContinue) req.end(body);
        });
      req.on('connect', (res, socket, head) => {
        socket.destroy();
        over(`connect ${res.statusCode} ${head}`);
      });
      req.on('error', (error) => over(errorOf(error)));
      if (held) return req.flushHeaders();
      if (flushed) {
        req.flushHeaders();
        Object.assign(req, flushed);
      }
      if (write) req.write(body);
      if (parts) {
        req.write(parts[0]);
        setTimeout(() => req.end(parts[1]), 50);
      } else if (!onContinue && !onInformation) req.end(write ? undefined : body);
    } catch (error) {
      over(`throws ${errorOf(error)}`);
    }
  });
  say(name, told);
}

const PATHS =
  "/a/../b /../../etc/passwd /%2e%2e/x /a/%2E%2e/b /a/./b /a/. /a/.. //a//b /a\\b /a|b /a\"b<c> /a?q='x' /a{b}`^ /a%zz /a?b#c /a#c ?q=1 a/b * http://far.test/x /a? /a?x=../y /a?x=\\y";
for (const path of PATHS.split(' ')) await ask(`path ${path}`, { path });
await ask('path OPTIONS *', { method: 'OPTIONS', path: '*' });
const METHODS = 'TRACE get patch PROPFIND M-SEARCH QUERY TRACK FOO HEAD OPTIONS DELETE';
for (const method of METHODS.split(' ')) await ask(`method ${method}`, { method });
await ask('method flushed', { method: 'POST', flushed: { method: 'PATCH', path: '/new' } });
// Ended by its answer only: a head without a body is a whole request.
for (const method of ['GET', 'HEAD', 'DELETE']) await ask(`held ${method}`, { method, held: true });
await ask('held POST', { method: 'POST', held: true, headers: { 'Content-Length': 0 } });
http.METHODS.push('FOO');
http.METHODS.splice(http.METHODS.indexOf('PUT'), 1);
await ask('method FOO made known', { method: 'FOO' });
await ask('method PUT forgotten', { method: 'PUT' });
await ask('method CONNECT', { method: 'CONNECT', path: 'far:443' });
for (const method of ['GET', 'HEAD', 'DELETE', 'OPTIONS', 'TRACE', 'POST']) {
  const length = { 'Content-Length': 4 };
  const chunked = { 'Transfer-Encoding': 'chunked' };
  await ask(`body length ${method}`, { method, headers: length, body: 'body' });
  await ask(`body end ${method}`, { method, body: 'body' });
  await ask(`body write ${method}`, { method, body: 'body', write: true });
  await ask(`body chunked ${method}`, { method, headers: chunked, body: 'body', write: true });
}
const FRAMES = {
  'length twice': ['Content-Length', '4', 'Content-Length', '4'],
  'length abc': ['Content-Length', 'abc'],
  'length short': ['Content-Length', '2'],
  'length long': ['Content-Length', '9'],
  'length and chunked': ['Content-Length', '4', 'Transfer-Encoding', 'chunked'],
  'length and a wide space': ['Content-Length', '4\u00a0'],
  'coding empty': ['Transfer-Encoding', '', 'Content-Length', '4'],
  'coding empty alone': ['Transfer-Encoding', ''],
  gzip: ['Transfer-Encoding', 'gzip'],
  'gzip, chunked': ['Transfer-Encoding', 'gzip, chunked'],
  'x-chunked, chunked': ['Transfer-Encoding', 'x-chunked, chunked'],
  'chunked and a tab': ['Transfer-Encoding', 'chunked\t'],
  'chunked, gzip': ['Transfer-Encoding', 'chunked, gzip'],
  'chunked twice': ['Transfer-Encoding', 'chunked', 'Transfer-Encoding', 'chunked'],
};
for (const [name, headers] of Object.entries(FRAMES))
  await ask(`frame ${name}`, { method: 'POST', headers: ['Host', 'h', ...headers], body: 'body' });
// Good, and its body never whole.
const huge = { 'Content-Length': '9007199254740993' };
await ask('frame length huge', { method: 'POST', headers: huge, body: 'body', limit: 500 });
const short = { method: 'POST', headers: { 'Content-Length': 2 } };
await ask('frame length short in parts', { ...short, parts: ['bo', 'dy'], act: { late: true } });
const none = { method: 'POST', headers: { 'Content-Length': 0 } };
await ask('frame length 0', { ...none, body: 'body', act: { late: true } });
await ask('frame length met', { ...short, parts: ['bo', undefined], act: { late: true } });
const bare = { setDefaultHeaders: false, headers: { Host: 'h' } };
await ask('frame no defaults', { method: 'POST', ...bare, body: 'body' });
// Outside, what the browser never tells is refused after 10 s.
const expect = { method: 'POST', body: 'body', limit: outside ? 15_000 : 2_000 };
await ask('expect', { ...expect, headers: { Expect: '100-continue' }, onContinue: true });
await ask('expect information', {
  ...expect,
  headers: { Expect: '100-continue' },
  onInformation: true,
});
await ask('expect goes on', { ...expect, headers: { Expect: '100-continue' } });
await ask('answer expect other', { ...expect, headers: { Expect: 'tea' } });
await ask('header trailer', {
  method: 'POST',
  headers: { Trailer: 'X-T', 'Transfer-Encoding': 'chunked' },
  body: 'body',
  write: true,
});
const HEADERS = {
  Cookie: 'a=1',
  Origin: 'http://o',
  Referer: 'r',
  TE: 'trailers',
  Via: 'v',
  DNT: '1',
  'Accept-Charset': 'u',
  Date: 'd',
  'Keep-Alive': 'k',
  'Sec-X': 's',
  'Proxy-X': 'p',
  'x-CaSe': 'V',
  'X-Latin': 'café',
  'X-Empty': '',
  'X-Space': '  a  b  ',
  'X-Two': ['1', '2'],
  'User-Agent': 'u',
  Connection: 'x-foo',
  Host: 'other.test',
};
for (const [name, value] of Object.entries(HEADERS))
  await ask(`header ${name}`, { headers: { [name]: value } });
await ask('header Cookie list', { headers: { Cookie: ['a=1', 'b=2'] } });
const unique = { uniqueHeaders: ['X-Tag'], headers: { 'X-Tag': ['a', 'b'] } };
await ask('header unique list', unique);
await ask('header array', { headers: ['x-A', '1', 'X-a', '2', 'Host', 'h'] });
await ask('header array without Host', { headers: ['x-A', '1'] });
const STATUSES = [
  100, 101, 102, 103, 199, 200, 204, 205, 299, 304, 399, 418, 499, 599, 600, 700, 899, 900, 999,
];
// Outside, how long the browser waits behind an interim head is the server's matter.
const wait = outside ? 15_000 : 2_000;
for (const status of STATUSES) await ask(`status ${status}`, { act: { status }, limit: wait });
await ask('status HEAD 700', { method: 'HEAD', act: { status: 700 } });
for (const message of ['', 'My Own', 'café', ' two  spaces '])
  await ask(`answer message ${JSON.stringify(message)}`, { act: { status: 200, message } });
const answered = {
  'Set-Cookie': ['a=1', 'b=2'],
  'x-CaSe': 'V',
  'X-Latin': 'café',
  'X-Empty': '',
  'X-Two': ['1', '2'],
  'Content-Encoding': 'x',
};
await ask('answer headers', { act: { status: 200, headers: answered } });
const gzip = { status: 200, headers: { 'Transfer-Encoding': 'gzip' } };
await ask('answer gzip', { act: gzip });
await ask('answer trailers', { act: { status: 200, trailers: { 'X-T': 't' } } });
await ask('answer information', { act: { status: 200, info: true } });
await ask('answer length 304', { act: { status: 304, headers: { 'Content-Length': 9 } } });
const upgraded = { Connection: 'Upgrade', Upgrade: 'chat' };
await ask('answer upgrade', { act: { status: 101, headers: upgraded } });
await ask('answer information joined', {
  joinDuplicateHeaders: true,
  act: {
    raw: 'HTTP/1.1 103 Early Hints\r\nLocation: a\r\nLocation: b\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok',
  },
});
await ask('answer raw', {
  act: { raw: 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok' },
});

const handshake = {
  Connection: 'Upgrade',
  Upgrade: 'websocket',
  'Sec-WebSocket-Version': 13,
  'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
};
for (const path of ['/a#b', '/a\\b', '/a/../b', '?x'])
  await ask(`handshake ${path}`, { path, headers: handshake });

// A `net.Server` that answers by bytes.
const RAW =
  'early,chunks,trailers,upgrade,cut,length twice,status 99,status 1000,status abc,status 200OK,header name,header control,line ends first,version 2.0,version 1.9,HT,smtp,text';
const rawly = { port: rawPort };
for (const name of RAW.split(','))
  await ask(`raw ${name}`, { ...rawly, path: `/${encodeURIComponent(name)}` });
const upload = { ...rawly, method: 'POST', body: 'body', write: true };
await ask('raw written', { ...upload, headers: { 'X-Case': 'caf\u00e9' } });
await ask('raw written, chunked and a space', {
  ...upload,
  headers: ['Host', 'h', 'Transfer-Encoding', 'chunked '],
});
const waits = { Expect: '100-continue', 'Content-Length': 4 };
const patient = { ...rawly, path: '/expect', method: 'POST', body: 'body' };
await ask('raw expect', { ...patient, headers: waits, onContinue: true });

// The same by bytes of the program's own socket.
const close = 'Connection: close\r\n';
const BYTES = {
  dots: `GET /a/../b HTTP/1.1\r\nHost: h\r\n${close}\r\n`,
  trace: `TRACE / HTTP/1.1\r\nHost: h\r\n${close}\r\n`,
  body: `GET / HTTP/1.1\r\nHost: h\r\n${close}Content-Length: 4\r\n\r\nbody`,
  absolute: `GET http://far.test/x HTTP/1.1\r\nHost: h\r\n${close}\r\n`,
  star: `OPTIONS * HTTP/1.1\r\nHost: h\r\n${close}\r\n`,
  expect: `POST / HTTP/1.1\r\nHost: h\r\n${close}Expect: 100-continue\r\nContent-Length: 4\r\n\r\nbody`,
  'answer gzip': `GET / HTTP/1.1\r\nHost: h\r\n${close}x-do: ${JSON.stringify(gzip)}\r\n\r\n`,
  'without Host': `GET / HTTP/1.1\r\n${close}\r\n`,
  two: `GET /1 HTTP/1.1\r\nHost: h\r\n\r\nGET /2 HTTP/1.1\r\nHost: h\r\n${close}\r\n`,
};
for (const [name, text] of Object.entries(outside ? {} : BYTES)) {
  const told = await new Promise((done) => {
    let got = '';
    const socket = net.connect(port, host).setEncoding('latin1');
    const late = setTimeout(() => {
      done(`hangs ${got}`);
      socket.destroy();
    }, 2_000);
    const over = (last) => {
      clearTimeout(late);
      done(last);
    };
    socket.on('data', (part) => {
      got += part;
    });
    socket.on('error', (error) => over(errorOf(error)));
    socket.on('close', () => over(JSON.stringify(got)));
    socket.write(text);
  });
  say(`bytes ${name}`, told);
}

const FETCHES = {
  'GET dots': ["/a/../b?q='x'#c", { headers: { 'x-CaSe': 'V' } }],
  POST: [
    '/',
    {
      method: 'POST',
      body: 'body',
      headers: [
        ['X-Two', '1'],
        ['x-two', '2'],
      ],
    },
  ],
  205: ['/', { headers: { 'x-do': '{"status":205}' } }],
  600: ['/', { headers: { 'x-do': '{"status":600}' } }],
  'raw early': [`http://${host}:${rawPort}/early`],
  'raw names': [
    `http://${host}:${rawPort}/`,
    { method: 'POST', body: '0\r\n\r\n', headers: { 'X-CaSe': 'V' } },
  ],
};
for (const [name, [path, init]] of Object.entries(outside ? {} : FETCHES)) {
  const told = await fetch(new URL(path, `http://${host}:${port}`), init).then(
    async (res) => {
      const text = await res.text();
      const type = [...res.headers.keys()].filter((key) => key !== 'date').join('|');
      return `${res.status} ${JSON.stringify(res.statusText)} ${type} ${JSON.stringify(text)}`;
    },
    (error) => errorOf(error.cause ?? error),
  );
  say(`fetch ${name}`, told);
}
stop();
