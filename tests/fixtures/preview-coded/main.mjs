/** A server that compresses whatever the client asks for, as many do. */
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { constants, createGzip, deflateRawSync, deflateSync, gzipSync } from 'node:zlib';

let seed = 1;
const digits = (n) => {
  let out = '';
  while (out.length < n) {
    seed = (seed * 48_271) % 2_147_483_647;
    out += seed.toString(36);
  }
  return out;
};
const text = '{"one":"é"}';
const long = JSON.stringify([digits(300_000), digits(300_000)]);
const JSON_TYPE = { 'content-type': 'application/json' };
const base64 = (body) => Buffer.from(body, 'base64');
const whole = gzipSync(long);
// The preview's script shows it the address it has on localhost (ADR-0690).
const where =
  '<!doctype html><p></p><script>document.querySelector("p").textContent = location.href.slice(location.origin.length)</script>';

/** Name: coding, body, other headers, status. */
const answers = {
  gzip: ['gzip', gzipSync(text)],
  'x-gzip': ['x-gzip', gzipSync(text)],
  'GZIP in capitals': ['GZIP', gzipSync(text)],
  deflate: ['deflate', deflateSync(text)],
  'deflate without its head': ['deflate', deflateRawSync(text)],
  'gzip twice': ['gzip, gzip', gzipSync(gzipSync(text))],
  'gzip, then deflate': ['gzip, deflate', deflateSync(gzipSync(text))],
  identity: ['identity', text],
  'identity, gzip': ['identity, gzip', gzipSync(text)],
  'an empty name': ['', text],
  'a name nobody knows': ['utf-8', text],
  'gzip and a name nobody knows': ['gzip, utf-8', gzipSync(text)],
  compress: ['compress', text],
  'text said to be gzip': ['gzip', text],
  'nothing said to be gzip': ['gzip', ''],
  'gzip of nothing': ['gzip', gzipSync('')],
  // `brotliCompressSync(text)`, `zstdCompressSync(text)` of Node 24.
  br: ['br', base64('iwWAeyJvbmUiOiLDqSJ9Aw==')],
  zstd: ['zstd', base64('KLUv/SAMYQAAeyJvbmUiOiLDqSJ9')],
  'gzip of an archive': ['gzip', gzipSync(gzipSync(text)), { 'content-type': 'application/gzip' }],
  'a file .gz': ['gzip', gzipSync(text), { 'content-type': 'application/x-gzip' }],
  bytes: ['gzip', gzipSync(text), { 'content-type': 'application/octet-stream' }],
  'no type': ['gzip', gzipSync(text), { 'content-type': '' }],
  html: ['gzip', gzipSync('<p>é</p>'), { 'content-type': 'text/html; charset=utf-8' }],
  'document in gzip': ['gzip', gzipSync(where), { 'content-type': 'text/html' }],
  'document in both': [
    'deflate, gzip',
    gzipSync(deflateSync(where)),
    { 'content-type': 'text/html' },
  ],
  'not found': ['gzip', gzipSync(text), {}, 404],
  'a range': ['gzip', gzipSync(text), { 'content-range': 'bytes 0-32/33' }, 206],
  'a range from the middle': [
    'gzip',
    gzipSync(text).subarray(10),
    { 'content-range': 'bytes 10-32/33' },
    206,
  ],
  'no content': ['gzip', null, {}, 204],
  'reset content': ['gzip', null, {}, 205],
  'not modified': ['gzip', null, {}, 304],
  long: ['gzip', whole],
  'long, without its sum': ['gzip', whole.subarray(0, -8)],
  'long, half': ['gzip', whole.subarray(0, whole.length >> 1)],
  'long, a wrong sum': ['gzip', Buffer.concat([whole.subarray(0, -8), Buffer.alloc(8)])],
  'long, bytes behind': ['gzip', Buffer.concat([whole, Buffer.from('behind')])],
  'two archives in one': ['gzip', Buffer.concat([gzipSync(text), gzipSync(text)])],
  'long, damaged': [
    'gzip',
    Buffer.concat([
      gzipSync(long.slice(0, 300_000), { finishFlush: constants.Z_FULL_FLUSH }),
      Buffer.alloc(200, 0xff),
    ]),
  ],
  script: [
    'gzip',
    gzipSync('globalThis.loaded = "é";'),
    { 'content-type': 'text/javascript; charset=utf-8' },
  ],
  module: [
    'deflate',
    deflateSync('export default "é";'),
    { 'content-type': 'text/javascript; charset=utf-8' },
  ],
  style: ['gzip', gzipSync('body { color: rgb(1, 2, 3); }'), { 'content-type': 'text/css' }],
  image: [
    'gzip',
    gzipSync('<svg xmlns="http://www.w3.org/2000/svg" width="7" height="5"/>'),
    { 'content-type': 'image/svg+xml' },
  ],
  plain: ['gzip', gzipSync('plain é'), { 'content-type': 'text/plain; charset=utf-8' }],
};

/** Two parts, the second one once the page has seen the first. */
const parts = {};
const left = new Set();
const inParts = (name, type, res, one, two) => {
  // The page leaves one. Kept alive, a socket with no read in flight Chromium drains up to 5 s before it closes it.
  res.writeHead(200, { 'content-type': type, 'content-encoding': 'gzip', connection: 'close' });
  const gzip = createGzip();
  gzip.pipe(res);
  gzip.write(one);
  gzip.flush(constants.Z_SYNC_FLUSH);
  parts[name] = () => gzip.end(two);
  res.on('close', () => {
    if (!res.writableFinished) left.add(name);
  });
};

http
  .createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const name = searchParams.get('name');
    if (pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(readFileSync('page.html'));
    } else if (pathname === '/names') {
      res.writeHead(200, JSON_TYPE);
      res.end(JSON.stringify(Object.keys(answers)));
    } else if (pathname === '/answer') {
      const [coding, body, headers = {}, status = 200] = answers[name];
      const length = body === null ? {} : { 'content-length': Buffer.byteLength(body) };
      res.writeHead(status, {
        ...JSON_TYPE,
        ...length,
        'content-encoding': coding,
        etag: `"1"`,
        ...headers,
      });
      res.end(req.method === 'HEAD' || body === null ? undefined : body);
    } else if (pathname === '/events')
      inParts(name, 'text/event-stream', res, 'data: one\n\n', 'data: two\n\n');
    else if (pathname === '/lines')
      inParts(name, 'application/x-ndjson', res, '"one"\n', '"two"\n');
    else if (pathname === '/next') {
      parts[name]();
      res.end();
    } else if (pathname === '/left') {
      const wait = () => (left.has(name) ? res.end('left') : setTimeout(wait, 20));
      wait();
    } else if (pathname === '/damaged') {
      // The server does not end it. A short one Chromium reads for 5 s more before it closes.
      res.writeHead(200, { ...JSON_TYPE, 'content-encoding': 'gzip' });
      res.write('no gzip'.repeat(30_000));
      res.on('close', () => left.add(name));
    } else if (pathname === '/cut') {
      // The server breaks half way.
      const plain = searchParams.has('plain');
      res.writeHead(200, plain ? JSON_TYPE : { ...JSON_TYPE, 'content-encoding': 'gzip' });
      const body = plain ? Buffer.from(long) : whole;
      res.write(body.subarray(0, body.length >> 1), () => setTimeout(() => res.destroy(), 200));
    } else res.writeHead(404).end();
  })
  .listen(Number(process.argv[2]), () => console.log('up'));
