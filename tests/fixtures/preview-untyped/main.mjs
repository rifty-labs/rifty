import { readFileSync } from 'node:fs';
import http from 'node:http';
import { deflateSync, gzipSync } from 'node:zlib';

const TAGS =
  'a abbr address article aside b bdi big blockquote body br button canvas center code div divx dl em fieldset font footer form frameset h1 h10 h1x h2 h3 head header hr html htmlx i iframe img input label li link main meta nav noscript ol p param pre s script section select small span strong style sub svg table td template textarea title u ul video';
const STARTS = [
  '</p>',
  '<!doctype svg>',
  '<!doctype>',
  '<!DOCTYPE HTML PUBLIC "x">',
  '<!doctype  html>',
  '<!doctypehtml>',
  '<!-',
  '<!--',
  '<!---->',
  '<![CDATA[',
  '< h1>',
  '<',
  '<>',
  '<?php',
  '<?xml?>',
  '<?XML?>',
  '<b',
  '<h',
  '&lt;h1>',
  '\0<h1>',
  '\x01<h1>',
  '\x1b<h1>',
  '<h1>\0',
  '\ufeff<h1>',
  '\u00a0<h1>',
  '\u3000<h1>',
  '  \n<!-- told in a comment -->\n<p>text',
  '',
  'plain text',
  '{"a":1}',
];
const bytes = (...codes) => Buffer.from(codes);
/** Every way a body starts that a browser may take for HTML, by its first characters. */
const bodies = [
  ...TAGS.split(' ').flatMap((tag) => [`<${tag}>x`, `<${tag.toUpperCase()} id=1>`]),
  ...STARTS,
  ...[8, 9, 10, 11, 12, 13, 14, 0x1f, 32, 0x85].map((c) =>
    Buffer.concat([bytes(c), Buffer.from('<h1>x')]),
  ),
  ...[506, 507, 508, 509, 510, 511, 512].map((n) => `${' '.repeat(n)}<h1>x`),
  ...[505, 508].map((n) => `${' '.repeat(n)}<script>1</script>`),
  `<h1>${'я'.repeat(400)}`,
  Buffer.from('\ufeff<h1>', 'utf16le'),
  Buffer.from('\ufeff<h1>', 'utf16le').swap16(),
  bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
].map((body) => Buffer.from(body));

const RU = 'Привет, мир. Как дела?';
const HTML = `<h1>${RU}</h1>`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sent =
  (headers, body, status = 200) =>
  (res) => {
    res.statusCode = status;
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    res.end(body);
  };
const slow =
  (...parts) =>
  async (res) => {
    for (const part of parts) {
      res.write(part);
      await wait(200);
    }
    res.end();
  };
const cut = (part) => async (res) => {
  if (part) res.write(part);
  else res.flushHeaders();
  await wait(200);
  res.destroy();
};
const nosniff = { 'x-content-type-options': 'nosniff' };
const saved = (name) => ({ 'content-disposition': `attachment; filename=${name}` });

/** What else decides: other headers, and how the body comes. */
const cases = {
  ...Object.fromEntries(
    [
      '',
      'html',
      'text/html',
      'text/plain',
      'text/x',
      'unknown/unknown',
      'application/unknown; charset=utf-8',
      'application/octet-stream',
      'application/json',
      '*/*',
    ].map((type) => [`as "${type}"`, sent({ 'content-type': type }, HTML)]),
  ),
  html: sent({}, HTML),
  text: sent({}, RU),
  'an error': sent({}, HTML, 500),
  'no content': sent({}, undefined, 204),
  'not modified': sent({}, undefined, 304),
  'html, gzip': sent({ 'content-encoding': 'gzip' }, gzipSync(HTML)),
  'html, deflate': sent({ 'content-encoding': 'deflate' }, deflateSync(HTML)),
  'text, gzip': sent({ 'content-encoding': 'gzip' }, gzipSync(RU)),
  'html, nosniff': sent(nosniff, HTML),
  'html, nosniff, gzip': sent({ ...nosniff, 'content-encoding': 'gzip' }, gzipSync(HTML)),
  'html, br': sent(
    { 'content-encoding': 'br' },
    Buffer.from('CxeAPGgxPtCf0YDQuNCy0LXRgiwg0LzQuNGALiDQmtCw0Log0LTQtdC70LA/PC9oMT4D', 'base64'),
  ),
  'json, br': sent({ 'content-encoding': 'br' }, Buffer.from('CwOAeyJhIjoxfQM=', 'base64')),
  'html, zstd': sent(
    { 'content-encoding': 'zstd' },
    Buffer.from(
      'KLUv/SAveQEAPGgxPtCf0YDQuNCy0LXRgiwg0LzQuNGALiDQmtCw0Log0LTQtdC70LA/PC9oMT4=',
      'base64',
    ),
  ),
  'json, zstd': sent(
    { 'content-encoding': 'zstd' },
    Buffer.from('KLUv/SAHOQAAeyJhIjoxfQ==', 'base64'),
  ),
  'text, nosniff': sent(nosniff, RU),
  'png, nosniff': sent(nosniff, bytes(0x89, 0x50, 0x4e, 0x47)),
  'html, "NoSniff"': sent({ 'x-content-type-options': 'NoSniff' }, HTML),
  'html, "nosniff, x"': sent({ 'x-content-type-options': 'nosniff, x' }, HTML),
  'html, nosniff, as text/html': sent({ ...nosniff, 'content-type': 'text/html' }, HTML),
  'html to save': sent(saved('untyped.html'), HTML),
  'html to save, nosniff': sent({ ...saved('nosniff.html'), ...nosniff }, HTML),
  'text/html to save': sent({ ...saved('typed.html'), 'content-type': 'text/html' }, HTML),
  'html to save, gzip': sent(
    { ...saved('untyped-gzip.html'), 'content-encoding': 'gzip' },
    gzipSync(HTML),
  ),
  'text/html to save, gzip': sent(
    { ...saved('typed-gzip.html'), 'content-type': 'text/html', 'content-encoding': 'gzip' },
    gzipSync(HTML),
  ),
  'html, disposition of no known kind': sent({ 'content-disposition': 'x; filename=x.html' }, HTML),
  'html inline': sent({ 'content-disposition': 'Inline; filename=a.html' }, HTML),
  'html, disposition without a kind': sent({ 'content-disposition': 'filename=a.html' }, HTML),
  'html in parts': slow('  ', '\n<!doc', 'type html><p>', RU),
  'text in parts': slow('  ', '<', 'not html', RU),
  'html cut': cut('<h1>Report</h1>'),
  'text cut': cut('Report'),
  'undecided cut': cut(' <!doc'),
  'nothing, cut': cut(''),
  // Known by their first bytes: shown, as far as they came.
  'xml cut': cut('<?xml version="1.0"?><a>one</a>'),
  'png, then a break': cut(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)),
};

let go = () => {};
const begun = [];
const left = [];
const routes = {
  // A frame takes the charset nobody told from the page around it.
  page: (_, res) =>
    sent({ 'content-type': 'text/html; charset=windows-1251' }, readFileSync('page.html'))(res),
  names: (_, res) =>
    sent(
      { 'content-type': 'application/json' },
      JSON.stringify({ bodies: bodies.length, cases: Object.keys(cases) }),
    )(res),
  body: (index, res) => sent({}, bodies[index])(res),
  case: (name, res) => cases[name](res),
  // More than a browser waits for, then the rest when the page has seen it.
  long: (_, res) => {
    res.write('text '.repeat(1000));
    go = () => res.end('the rest');
  },
  go: (_, res) => {
    go();
    res.end();
  },
  begun: (name, res) => {
    res.on('close', () => left.push(`${name}: finished ${res.writableFinished}`));
    res.write(' <!doc', () => begun.push(name));
  },
  told: (_, res) =>
    sent({ 'content-type': 'application/json' }, JSON.stringify({ begun, left }))(res),
};

http
  .createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const route = routes[pathname.slice(1) || 'page'];
    if (route) route(searchParams.get('name'), res);
    else res.writeHead(404).end();
  })
  .listen(Number(process.argv[2]), () => console.log('up'));
