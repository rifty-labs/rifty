import { readFileSync } from 'node:fs';
import http from 'node:http';

const t = (s) => Buffer.from(s, 'latin1');
const b = (...codes) => Buffer.from(codes);
/**
 * Starts of a body that Chromium's `net/base/mime_sniffer.cc` knows, by the parts the server writes, and
 * near misses: its `kMagicNumbers`, the bytes and marks of its binary test, the `<?xml` of its HTML one.
 */
const STARTS = {
  From: [t('From the server: processing')],
  '>From': [t('>From the server')],
  '#!': [t('#!/usr/bin/env node\nconsole.log(1);\n')],
  '#!, split': [t('#'), t('!/usr/bin/env node\n')],
  'From, split': [t('Fr'), t('om the server')],
  // HTML behind such a start is text: no script of it runs, the page's does not go in.
  '#!<script>': [t('#!<html><script>document.write("ran")</script><h1>one</h1>')],
  'From <script>': [t('From <html><script>document.write("ran")</script><h1>one</h1>')],
  '%!': [t('%! a script')],
  '%!PS-Adobe-': [t('%!PS-Adobe-3.0\n')],
  '%PDF-': [t('%PDF-1.7\n')],
  GIF87a: [t('GIF87a')],
  GIF89a: [t('GIF89a')],
  JPEG: [b(0xff, 0xd8, 0xff, 0xe0)],
  BM: [t('BM')],
  '.RMF': [t('.RMF')],
  // Its table's `.` is any byte.
  ARMF: [t('ARMF')],
  'ARMF, split': [t('A'), t('RMF')],
  '<RMF': [t('<RMF')],
  'I I': [t('I I')],
  'II*': [t('II*')],
  ID3: [t('ID3 tag')],
  'RIFF....WEBPVP': [t('RIFFxxxxWEBPVP8 ')],
  MZ: [t('MZ')],
  WMF: [b(0xd7, 0xcd, 0xc6, 0x9a)],
  ASF: [
    b(0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0, 0xaa, 0, 0x62, 0xce, 0x6c),
  ],
  PNG: [b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)],
  gzip: [b(0x1f, 0x8b, 0x08)],
  webm: [b(0x1a, 0x45, 0xdf, 0xa3)],
  zip: [t('PK\x03\x04')],
  RAR: [t('Rar!\x1a\x07\x00')],
  'MM\\0*': [t('MM\x00*')],
  '<?xml': [t('<?xml version="1.0"?><a>one</a>')],
  '  <?xml': [t('  <?xml version="1.0"?><a>one</a>')],
  'BOM utf-8': [b(0xef, 0xbb, 0xbf, 0x74, 0x65, 0x78, 0x74)],
  'BOM utf-16le': [b(0xff, 0xfe, 0x74, 0x00)],
  'BOM utf-16be': [b(0xfe, 0xff, 0x00, 0x74)],
  'binary byte': [t('\x01text')],
  ESC: [t('\x1btext')],
  // Not Chromium's: its `kExtraMagicNumbers` are for files only.
  from: [t('from the server')],
  ' From': [t(' From the server')],
  xxRMF: [t('xxRMF')],
  Fro: [t('Fro')],
  Report: [t('Report: processing')],
  '#define': [t('#define X 1')],
  fLaC: [t('fLaC')],
  'OggS\\0': [t('OggS\x00')],
  'FF E0': [b(0xff, 0xe0, 0x41)],
  html: [t('<h1>Report</h1>')],
};
const HEADERS = {
  none: {},
  nosniff: { 'x-content-type-options': 'nosniff' },
  'text/plain': { 'content-type': 'text/plain' },
  'application/octet-stream': { 'content-type': 'application/octet-stream' },
  'text/html': { 'content-type': 'text/html' },
};
/**
 * [header, state, length]. Not here, as they are not as on localhost: HTML still open (it comes whole),
 * `text/plain` cut short (`net/preview-text-cut-short`), a cut before the head goes (a 502), a body with a mark
 * cut short: from a service worker Chromium shows it by chance, as that text.
 */
const ROWS = [
  ...['end', 'open', 'cut'].flatMap((state) => [
    ['none', state, 'short'],
    ['nosniff', state, 'short'],
  ]),
  ['none', 'open', 'long'],
  ['none', 'cut', 'long'],
  ['text/html', 'end', 'short'],
  ['text/html', 'cut', 'short'],
  ...['end', 'open'].flatMap((state) => [
    ['text/plain', state, 'short'],
    ['application/octet-stream', state, 'short'],
  ]),
];
const LONG = t('x'.repeat(1100));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cases = {};
for (const [start, parts] of Object.entries(STARTS))
  for (const [header, state, length] of ROWS) {
    if (start === 'html' && state === 'open' && header !== 'nosniff') continue;
    // HTML told: the script goes in. Other bytes told so are not of the sniffing.
    if (header === 'text/html' && start !== 'html') continue;
    if (start.startsWith('BOM') && header === 'none' && state === 'cut' && length === 'short')
      continue;
    const body =
      length === 'long' ? [...parts.slice(0, -1), Buffer.concat([parts.at(-1), LONG])] : parts;
    cases[[start, state, length, header].join(' | ')] = async (res) => {
      res.writeHead(200, HEADERS[header]);
      for (const [i, part] of body.entries()) {
        if (i > 0) await wait(200);
        res.write(part);
      }
      if (state === 'open') return;
      if (state === 'end') return res.end();
      // Chromium loses what a service worker gave right before a break.
      await wait(1000);
      res.destroy();
    };
  }

http
  .createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (pathname === '/page') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(readFileSync('page.html'));
    } else if (pathname === '/names') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(Object.keys(cases)));
    } else if (pathname === '/case') cases[searchParams.get('name')](res);
    else res.writeHead(404).end();
  })
  .listen(Number(process.argv[2]), () => console.log('up'));
