/**
 * dd-trace 6.32.0: starts with a program (it reads `process.config`), and finds a request's client among
 * the addresses proxies wrote (`net.BlockList`). hot-shots 19.0.0, a StatsD client, sends its metrics
 * where no agent listens (`node:dgram`); `ends.cjs` ends with a socket still open, `order.cjs` hears of the
 * refused datagram before its immediates. `sent.cjs`: an agent it forks decodes the one trace of
 * a request, its client's span and its server's. `import.mjs`: `net` alone loads no `node-sockets.js`.
 * What they print is Node v24.16.0's (`no-coi/no-coi-dd-trace.spec.ts` runs both).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

export const DD_TRACE_LOCK = 'e2e-dd-trace';

export const DD_TRACE_FILES: Readonly<Record<string, string>> = {
  'import.mjs': `import net, { isIP } from 'node:net';
import * as all from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
syncBuiltinESMExports();
console.log(isIP('::1'), 'BlockList' in all, all.default === net);
`,
  'ends.cjs': `const socket = require('node:dgram').createSocket('udp4');
socket.send('up', 8125, (error, size) => { console.log(error, size, socket.address().port > 0); process.exit(0); });
`,
  'order.cjs': `const socket = require('node:dgram').createSocket('udp4').on('error', (error) => console.log(error.code));
socket.on('close', () => console.log('close')).connect(8125, () => {
  setImmediate(() => { console.log('immediate'); socket.close(); });
  socket.send('up', () => console.log('sent'));
});
`,
  'metrics.cjs': `const { StatsD } = require('hot-shots');
const errorHandler = (error) => console.log('error', error.message);
const client = new StatsD({ prefix: 'site.', globalTags: { env: 'dev' }, errorHandler });
client.increment('views', 1, ['page:home'], (error, size) => {
  console.log(error, size);
  client.gauge('users', 5);
  const six = new StatsD({ host: '::1', protocol: 'udp', udpSocketOptions: { type: 'udp6' }, maxBufferSize: 1000, errorHandler });
  six.timing('load', 12);
  six.close((error) => client.close((again) => console.log('closed', error, again)));
});
`,
  'client.cjs': `const tracer = require('dd-trace').init({ startupLogs: false });
const { extractIp } = require('dd-trace/packages/dd-trace/src/plugins/util/ip_extractor');
const from = (forwarded) => extractIp(undefined, { headers: { 'x-forwarded-for': forwarded } });
console.log(from('10.0.0.7, 192.168.1.1, 8.8.8.8'), from('fc00::1, 2001:4860:4860::8888'));
console.log(from('::ffff:172.16.0.1, 1.1.1.1'), from('169.254.10.1'));
console.log(tracer.trace('work', (span) => { span.setTag('user', 5); return 'traced'; }));
process.exit(0);
`,
  // msgpackr's decoder, the tests' own: the `e2e-dd-trace` lock's tree has none.
  'msgpackr.cjs': readFileSync(
    createRequire(import.meta.url).resolve('msgpackr/unpack-no-eval'),
    'utf8',
  ),
  // dd-trace's body: chunks of spans; a trace id's upper half is `_dd.p.tid` of a chunk's first span.
  'agent.cjs': String.raw`const unpackr = new (require('./msgpackr.cjs').Unpackr)({ useRecords: false, mapsAsObjects: true, int64AsType: 'bigint' });
const spans = [];
require('http').createServer((req, res) => {
  const parts = [];
  req.on('data', (part) => parts.push(part)).on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    res.end('{"rate_by_service":{}}');
    if (!req.url.endsWith('/traces')) return;
    try {
      for (const chunk of unpackr.unpack(Buffer.concat(parts))) {
        const high = chunk[0].meta['_dd.p.tid'];
        if (!/^[0-9a-f]{16}$/.test(high)) throw new Error('_dd.p.tid ' + high);
        for (const { name, trace_id, meta } of chunk) {
          const url = meta['http.url'];
          spans.push({ name, id: high + BigInt(trace_id).toString(16).padStart(16, '0'), said: [meta['http.method'], url && new URL(url).pathname] });
        }
      }
    } catch (error) {
      return process.send([req.method, req.url, 'undecodable:', error.message].join(' '));
    }
    const names = ['web.request', 'http.request'].filter((name) => spans.some((span) => span.name === name));
    if (names.length < 2) return;
    const ids = new Set(spans.map((span) => span.id));
    const asked = ['GET', '/hello'].filter((text) => spans.some((span) => span.said.includes(text)));
    process.send([req.method, req.url, req.headers['datadog-meta-lang'], ...asked, ...names, ids.size].join(' '));
  });
}).listen(0, function () { process.send(this.address().port); });
process.on('disconnect', () => process.exit());
`,
  'sent.cjs': `const agent = require('child_process').fork('./agent.cjs');
agent.once('message', (port) => {
  // Not \`/\`: the playground's preview asks every server for it.
  require('dd-trace').init({ url: 'http://127.0.0.1:' + port, startupLogs: false })
    .use('http', { server: { blocklist: ['/'] } });
  const http = require('http');
  const server = http.createServer((req, res) => res.end('hello')).listen(0, () => {
    http.get({ port: server.address().port, path: '/hello' }, (res) => {
      res.setEncoding('utf8').on('data', (text) => console.log(res.statusCode, text));
    });
  });
  agent.on('message', (told) => { console.log(told); agent.kill(); process.exit(0); });
});
`,
};

/** What the terminal runs, with its output: the exit code is 0. */
export const DD_TRACE_RUNS: readonly (readonly [line: string, output: string])[] = [
  ['node import.mjs', '6 true true\n'],
  ['node ends.cjs', 'null 2 true\n'],
  ['node order.cjs', 'sent\nECONNREFUSED\nimmediate\nclose\n'],
  // The first to load dd-trace, which keeps its tracer, `url` too, on `globalThis`: no-COI commands share it
  // (backlog distribution/no-coi-node-process-realm).
  ['node sent.cjs', '200 hello\nPUT /v0.4/traces nodejs GET /hello web.request http.request 1\n'],
  ['node metrics.cjs', 'null undefined\nclosed undefined undefined\n'],
  ['node client.cjs', '8.8.8.8 2001:4860:4860::8888\n1.1.1.1 169.254.10.1\ntraced\n'],
];
