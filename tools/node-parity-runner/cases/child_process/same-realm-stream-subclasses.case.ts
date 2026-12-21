import type { ParityCase } from '../../src/types.ts';

// TODO(backlog: runtime-js/same-realm-child-stream-subclasses)
// The loader's stream is per child. HTTP and net still construct on the root.
// Keep the identity pin separate from delivery, completion and cancellation.
const program = String.raw`
  const s = require('node:stream');
  const http = require('node:http');
  const net = require('node:net');
  const zlib = require('node:zlib');
  const [kind, op] = process.argv.slice(2);
  if (op === 'override') s.setDefaultHighWaterMark(false, 23456);
  const chunks = [];
  let server;
  const hold = setTimeout(() => { console.log('timeout'); process.exit(1); }, 5000);
  function report(status, value) {
    clearTimeout(hold);
    server?.close();
    console.log(status, value);
  }
  function observe(src, reply) {
    if (op === 'identity' || op === 'override') {
      const Base = kind === 'gzip' ? s.Transform : kind === 'socket' ? s.Duplex : s.Readable;
      report(src instanceof Base ? 'local' : 'foreign', src.readableHighWaterMark);
      src.resume();
      reply?.();
      return;
    }
    if (op === 'abort') {
      const ac = new AbortController();
      src.on('error', err => report('abort', err.code));
      s.addAbortSignal(ac.signal, src);
      ac.abort();
      return;
    }
    function collect(bytes) {
      chunks.push(bytes);
      if (kind === 'socket' && Buffer.concat(chunks).toString().endsWith('sample')) reply();
    }
    function complete(err) {
      if (kind === 'request') reply();
      const bytes = Buffer.concat(chunks);
      if (err) return report('error', err.code);
      if (kind === 'gzip') return zlib.gunzip(bytes, (error, data) =>
        report('decoded', error?.code ?? data.toString()));
      const start = kind === 'socket' ? bytes.indexOf('\r\n\r\n') + 4 : 0;
      report('body', bytes.subarray(start).toString());
    }
    const sink = new s.Writable({write(bytes, _, cb) { collect(bytes); cb(); }});
    if (op === 'pipeline') s.pipeline(src, sink, complete);
    if (op === 'finished') {
      s.finished(src, complete);
      src.on('data', collect);
    }
    if (op === 'pipe') {
      sink.on('finish', complete);
      src.pipe(sink);
    }
    if (op === 'iterate') {
      (async () => { for await (const bytes of src) collect(bytes); })().then(complete, complete);
    }
  }
  if (kind === 'gzip') {
    const gzip = zlib.createGzip();
    observe(gzip);
    if (op !== 'abort') gzip.end('sample');
  } else {
    server = kind === 'socket'
      ? net.createServer(socket => observe(socket, () => socket.end(
          'HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')))
      : http.createServer((req, res) => {
          if (kind === 'request') observe(req, () => res.end());
          else { req.resume(); res.end('sample'); }
        });
    server.listen(0, '127.0.0.1', () => {
      const req = http.request({
        host: '127.0.0.1', port: server.address().port, method: 'POST', agent: false,
        headers: { 'Content-Length': '6', Connection: 'close' },
      }, res => {
        if (kind === 'response') observe(res);
        else res.resume();
      });
      req.on('error', err => {
        console.log('transport', err.code);
      });
      req.end('sample');
    });
  }
`;

// Linux Node 24.16.0, main fe5552979, and same-realm fallback respectively.
// The override changed the parent to 23456 on main. Node and rifty now keep it at 65536.
const identities = [
  ['request', 'local 23456', 'local 23456', 'foreign 65536'],
  ['response', 'local 23456', 'local 23456', 'foreign 65536'],
  ['socket', 'local 23456', 'foreign undefined', 'foreign 65536'],
  ['gzip', 'local 23456', 'local 23456', 'local 23456'],
] as const;

export default {
  kind: 'http',
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  drainCapMs: 10_000,
  setup: { files: { 'project/child.cjs': program } },
  code: `
    const { spawn } = require('node:child_process');
    (async () => {
      for (const kind of ${JSON.stringify(identities.map(([kind]) => kind))}) {
        for (const op of ['identity', 'override', 'pipeline', 'finished', 'pipe', 'iterate', 'abort']) {
          const child = spawn('node', ['child.cjs', kind, op]);
          let out = '', err = '';
          child.stdout.on('data', b => out += b);
          child.stderr.on('data', b => err += b);
          const code = await new Promise(resolve => child.on('close', resolve));
          if (code !== 0 || err) console.log('failure', code, err);
          console.log(kind, op, out.trim(), require('node:stream').getDefaultHighWaterMark(false));
        }
      }
    })();
  `,
  nodeDeclared(oracle) {
    let stdout = oracle;
    for (const [kind, node, , fallback] of identities) {
      if (kind === 'gzip') continue;
      for (const op of ['identity', 'override']) {
        const row = `${kind} ${op} `;
        const local = op === 'identity' ? 'local 65536' : node;
        if (!stdout.includes(`${row + local} 65536`)) throw new Error(`Unexpected Node row ${row}`);
        stdout = stdout.replace(row + local, row + fallback);
      }
    }
    return stdout;
  },
} satisfies ParityCase;
