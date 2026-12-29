// What a link with `download` can meet: names, errors, redirects, a body that comes in parts.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';

const files = {
  plain: { 'content-type': 'text/csv' },
  attach: { 'content-disposition': 'attachment; filename="header.csv"' },
  bare: { 'content-disposition': 'attachment' },
  inline: { 'content-disposition': 'inline; filename="inline.csv"' },
  star: { 'content-disposition': `attachment; filename="x.csv"; filename*=UTF-8''%D1%84.csv` },
  unnamed: { 'content-disposition': 'attachment; filename=""' },
  quoted: { 'content-disposition': 'attachment; x="a; filename=b"' },
  typeless: { 'content-disposition': 'filename="typeless.csv"' },
  // UTF-8 as it is: Node writes a header's characters as bytes.
  raw: {
    'content-disposition': Buffer.from('attachment; filename="файл 5%.csv"').toString('latin1'),
  },
  html: { 'content-type': 'text/html' },
  untyped: {},
  empty: { 'content-type': 'text/csv' },
};
const coded = gzipSync('body of coded');
const codings = {
  coded: { 'content-type': 'text/csv' },
  sized: { 'content-type': 'text/csv', 'content-length': coded.length },
  codedhtml: { 'content-type': 'text/html' },
  archive: { 'content-type': 'application/gzip' },
};
const port = Number(process.argv[2]);
const asked = [];
let release;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');
  const name = pathname.slice(1);
  if (name === '' || name === 'csp') {
    res.setHeader('content-type', 'text/html');
    if (name === 'csp') res.setHeader('content-security-policy', "frame-src 'none'");
    return res.end(readFileSync(new URL('./page.html', import.meta.url)));
  }
  if (name === 'asked') return res.end(JSON.stringify(asked));
  if (name === 'release') return res.end(release());
  asked.push([`${req.method} ${req.url}`, req.headers]);
  if (name === 'held')
    await new Promise((resolve) => {
      release = resolve;
    });
  if (name === 'redirect') {
    const to = Buffer.from(searchParams.get('to')).toString('latin1');
    return res.writeHead(302, { location: to }).end();
  }
  if (name === 'e206') return res.writeHead(206, { 'content-range': 'bytes 3-6/10' }).end('part');
  if (name === 'e304') return res.writeHead(304, { location: '/plain' }).end();
  if (name === 'e204') return res.writeHead(204).end();
  if (name === 'e404' || name === 'e500')
    return res.writeHead(Number(name.slice(1)), files.attach).end('<h1>no</h1>');
  if (name === 'gone') return req.socket.destroy();
  if (name === 'cut') {
    // Chromium asks a server with a validator for the rest.
    res.writeHead(200, { 'content-length': 100, etag: '"cut"', 'accept-ranges': 'bytes' });
    res.write('half');
    return setTimeout(() => res.destroy(), 100);
  }
  if (name in codings)
    return res.writeHead(200, { ...codings[name], 'content-encoding': 'gzip' }).end(coded);
  res.writeHead(200, files[name] ?? {});
  if (name === 'slow') {
    for (let part = 0; part < 8; part++) {
      res.write(Buffer.alloc(1e6, 'x'));
      await sleep(150);
    }
    return res.end();
  }
  if (name === 'endless') {
    res.on('close', () => asked.push(['endless closed']));
    while (!res.destroyed) {
      if (!res.write(Buffer.alloc(1e6))) await Promise.race([sleep(5000), once(res)]);
    }
    return;
  }
  res.end(name === 'empty' ? '' : `body of ${name}`);
}).listen(port, () => console.log('up'));

const once = (res) => new Promise((resolve) => res.once('drain', resolve).once('close', resolve));
