import { readFileSync } from 'node:fs';
import http from 'node:http';
import { constants, deflateSync, gzipSync } from 'node:zlib';

const page = (head, body = 'привет') =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
/** windows-1251 of ASCII and Russian small letters. */
const cp1251 = (text) =>
  Buffer.from([...text].map((c) => c.charCodeAt(0)).map((u) => (u < 128 ? u : u - 0x350)));
const utf16be = (text) => Buffer.from(text, 'utf16le').swap16();

const documents = {
  'charset in a header': ['; charset=windows-1251', cp1251(page(''))],
  'charset in a meta': ['', cp1251(page('<meta charset="windows-1251">'))],
  'charset in http-equiv': [
    '',
    cp1251(page('<meta http-equiv="Content-Type" content="text/html; charset=windows-1251">')),
  ],
  'charset utf-8 in a meta': ['', page('<meta charset="utf-8">')],
  'charset unknown': ['; charset=x-unknown-9', page('<meta charset="utf-8">')],
  'charset untold': ['', page('')],
  'utf-8 mark': ['', `\ufeff${page('')}`],
  'utf-16le mark': ['', Buffer.from(`\ufeff${page('')}`, 'utf16le')],
  'utf-16be mark': ['; charset=utf-8', utf16be(`\ufeff${page('')}`)],
  'utf-16le in a header': ['; charset=utf-16le', Buffer.from(page(''), 'utf16le')],
  'utf-16le by another name': ['; charset=unicode', Buffer.from(page(''), 'utf16le')],
  'utf-8 mark against the header': ['; charset=utf-16le', `\ufeff${page('')}`],
  'no head': ['; charset=utf-8', '<!doctype html><p>привет</p>'],
  'no doctype': ['; charset=utf-8', '<p>привет</p>'],
  'tags in a script': [
    '; charset=utf-8',
    "<script>document.title = '<!doctype html><html><head>'</script><p>привет</p>",
  ],
  'tags in a comment': [
    '; charset=utf-8',
    `<?xml version="1.0"?><!-- <head> -->${page('', '<b title="a > b">привет</b>')}`,
  ],
  'a bracket in an attribute': [
    '; charset=utf-8',
    `<!doctype html><html data-a='>'><head data-b="a > b"><title>t</title></head>привет`,
  ],
};

// Bodies of several parts, which do not compress away.
let seed = 1;
const digits = (n) => {
  let out = '';
  while (out.length < n) {
    seed = (seed * 48_271) % 2_147_483_647;
    out += seed.toString(36);
  }
  return out;
};
const first = page('', digits(300_000));
const html = first + digits(300_000);
const coded = {};
for (const [coding, compress, sum] of [
  ['gzip', gzipSync, 8],
  ['deflate', deflateSync, 4],
]) {
  const whole = compress(html);
  Object.assign(coded, {
    [`${coding} whole`]: whole,
    [`${coding} without its sum`]: whole.subarray(0, -sum),
    [`${coding} half`]: whole.subarray(0, whole.length >> 1),
    // A block of a type there is not.
    [`${coding} damaged`]: Buffer.concat([
      compress(first, { finishFlush: constants.Z_FULL_FLUSH }),
      Buffer.alloc(200, 0xff),
    ]),
    [`${coding} with a wrong sum`]: Buffer.concat([whole.subarray(0, -sum), Buffer.alloc(sum)]),
    [`${coding} with bytes behind`]: Buffer.concat([whole, Buffer.from('behind')]),
  });
}

const left = Promise.withResolvers();
const routes = {
  // A frame takes the charset nobody told from the page around it: here one that garbles UTF-8.
  page: (_name, res) => {
    res.setHeader('content-type', 'text/html; charset=windows-1252');
    res.end(readFileSync('page.html'));
  },
  names: (_name, res) =>
    res.end(JSON.stringify({ documents: Object.keys(documents), coded: Object.keys(coded) })),
  document: (name, res) => {
    const [charset, body] = documents[name];
    res.setHeader('content-type', `text/html${charset}`);
    res.end(body);
  },
  coded: (name, res) => {
    res.setHeader('content-encoding', name.split(' ')[0]);
    res.end(coded[name]);
  },
  // A few characters, then silence.
  begun: (_name, res) => {
    res.on('close', () => left.resolve(`closed ${res.writableFinished}`));
    res.write('<html>');
  },
  // A render that fails half way.
  broken: (_name, res) => {
    res.write('<h1>Report</h1><p>row 1</p>');
    setTimeout(() => res.destroy(), 200);
  },
  left: async (_name, res) => res.end(await left.promise),
};

http
  .createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const route = routes[pathname.slice(1) || 'page'];
    res.setHeader('content-type', 'text/html');
    if (route) route(searchParams.get('name'), res);
    else res.writeHead(404).end();
  })
  .listen(Number(process.argv[2]), () => console.log('up'));
