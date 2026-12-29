import type { ParityCase } from '../../src/types.ts';

const program = `
let at = 0;
const mine = { now: () => at };
performance.now = mine.now;
Object.defineProperty(globalThis, 'performance', { value: Object.assign(Object.create(performance), mine), configurable: true, writable: true });
Date.now = () => at;
const http = require('http'), net = require('net');
const run = (name, leap) => new Promise((done) => {
  const s = http.createServer({ headersTimeout: 200, requestTimeout: 200, connectionsCheckingInterval: 30 }, (q, r) => setTimeout(() => r.end('slow'), 60));
  s.listen('clock.sock', () => {
    const path = s.address();
    let got = '', whole;
    const half = net.connect(path).on('data', (d) => got += d).on('error', () => {}).on('close', () => { console.log(name, 'half', got.slice(0, 28), 'whole', whole); s.close(done); });
    half.write('GET / HTTP/1.1\\r\\n');
    http.get({ socketPath: path, agent: false }, (r) => { r.resume(); whole = r.statusCode; }).on('error', (e) => { whole = e.code; });
    if (leap) setTimeout(() => { at += 1e9; }, 20);
  });
});
(async () => { await run('stands', false); await run('leaps', true); process.exit(); })();
`;
/** A test's fake clock, in place before the first connection: the server's limits go by the real one. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: { files: { 'program.cjs': program } },
  code: `require('node:child_process').fork('program.cjs').on('close', (code) => console.log('exit', code));`,
} satisfies ParityCase;
