// node handshake.mjs tls.wasm DIR: probe.cc's TLS with itself, with Node's client and with Node's server.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import tls from 'node:tls';
// A directory that has selfsigned@3.
const require = createRequire(`${process.argv[3]}/package.json`);
const mk = (cn, opts = {}) =>
  require('selfsigned').generate([{ name: 'commonName', value: cn }], {
    keySize: 2048,
    days: 30,
    algorithm: 'sha256',
    extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: cn }] }],
    ...opts,
  });
const pem = mk('localhost');
const t0 = performance.now();
const mod = new WebAssembly.Module(fs.readFileSync(process.argv[2]));
const t1 = performance.now();
export function load() {
  // biome-ignore lint/style/useConst: the imports read it before the instance is there.
  let mem;
  const imports = { node: {}, wasi_snapshot_preview1: {} };
  for (const { module, name } of WebAssembly.Module.imports(mod)) imports[module][name] = () => 8;
  Object.assign(imports.wasi_snapshot_preview1, {
    random_get: (p, n) => {
      crypto.getRandomValues(new Uint8Array(mem.buffer, p, n));
      return 0;
    },
    clock_time_get: (_a, _b, p) => {
      new DataView(mem.buffer).setBigUint64(p, BigInt(Date.now()) * 1000000n, true);
      return 0;
    },
    environ_sizes_get: (a, b) => {
      const v = new DataView(mem.buffer);
      v.setUint32(a, 0, true);
      v.setUint32(b, 0, true);
      return 0;
    },
    environ_get: () => 0,
    fd_write: () => 8,
  });
  const x = new WebAssembly.Instance(mod, imports).exports;
  mem = x.memory;
  x._initialize();
  const u8 = () => new Uint8Array(mem.buffer);
  const str = (s) => {
    if (s == null) return 0;
    const b = Buffer.from(`${s}\0`, 'latin1');
    const p = x.t_malloc(b.length);
    u8().set(b, p);
    return p;
  };
  const buf = x.t_malloc(65536);
  const err = () => Buffer.from(u8().slice(buf, buf + x.t_error(buf, 300))).toString();
  const conn = (ctx, server, host, alpn = '') => {
    const c = x.t_conn(ctx, server ? 1 : 0, str(host), str(alpn), alpn.length);
    return {
      c,
      hs: () => {
        const r = x.t_hs(c);
        return r === 1 ? `fail ${err()}` : r;
      },
      feed(b) {
        for (let i = 0; i < b.length; i += 65536) {
          const s = b.subarray(i, i + 65536);
          u8().set(s, buf);
          x.t_feed(c, buf, s.length);
        }
      },
      drain() {
        const o = [];
        for (let n = x.t_drain(c, buf, 65536); n > 0; n = x.t_drain(c, buf, 65536))
          o.push(u8().slice(buf, buf + n));
        return Buffer.concat(o);
      },
      write(b) {
        u8().set(b, buf);
        return x.t_write(c, buf, b.length);
      },
      read() {
        const o = [];
        for (let n = x.t_read(c, buf, 65536); n > 0; n = x.t_read(c, buf, 65536))
          o.push(u8().slice(buf, buf + n));
        return Buffer.concat(o);
      },
      info: () => Buffer.from(u8().slice(buf, buf + x.t_info(c, buf, 1024))).toString(),
    };
  };
  return { ctx: (k, c, ca) => x.t_ctx(str(k), str(c), str(ca)), conn, err, mem };
}
const w = load();
const t2 = performance.now();
const sctx = w.ctx(pem.private, pem.cert);
const cctx = w.ctx(null, null, pem.cert);
const t3 = performance.now();
console.log(
  'compile',
  (t1 - t0).toFixed(1),
  'instantiate',
  (t2 - t1).toFixed(1),
  'contexts',
  (t3 - t2).toFixed(1),
  'ms',
);
const alpn = '\x02h2\x08http/1.1';
const pump = (a, b) => {
  for (let i = 0; i < 8; i++) {
    a.hs();
    b.feed(a.drain());
    b.hs();
    a.feed(b.drain());
  }
};
for (let i = 0; i < 4; i++) {
  const t = performance.now();
  const c = w.conn(cctx, false, 'localhost', alpn);
  const s = w.conn(sctx, true, null, alpn);
  pump(c, s);
  const d = performance.now() - t;
  if (i === 0 || i === 3)
    console.log(
      'handshake both ends',
      d.toFixed(1),
      'ms',
      c.hs(),
      s.hs(),
      '| client:',
      c.info(),
      '| server:',
      s.info(),
    );
  if (i === 3) {
    const chunk = Buffer.alloc(16384, 7);
    const t = performance.now();
    let got = 0;
    for (let k = 0; k < 640; k++) {
      s.write(chunk);
      c.feed(s.drain());
      got += c.read().length;
    }
    const ms = performance.now() - t;
    console.log(
      '10 MiB through both ends',
      ms.toFixed(0),
      'ms',
      got,
      'mem',
      w.mem.buffer.byteLength >> 20,
      'MiB',
    );
  }
}
// Against live Node: our server with Node's client, Node's server with our client.
const { default: net } = await import('node:net');
const srv = net
  .createServer((sock) => {
    const s = w.conn(sctx, true, null, '\x08http/1.1');
    sock
      .on('data', (d) => {
        s.feed(d);
        s.hs();
        const r = s.read();
        if (r.length)
          s.write(
            Buffer.from('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi'),
          );
        const o = s.drain();
        if (o.length) sock.write(o);
      })
      .on('error', () => {});
  })
  .listen(0, () => {
    const { port } = srv.address();
    import('node:https').then(({ default: https }) =>
      https
        .get({ port, host: 'localhost', ca: pem.cert, agent: false }, (r) => {
          console.log(
            'Node client, wasm server:',
            r.statusCode,
            r.socket.getProtocol(),
            r.socket.authorized,
            r.socket.getCipher().name,
            r.socket.alpnProtocol,
          );
          const ns = tls
            .createServer({ key: pem.private, cert: pem.cert, ALPNProtocols: ['http/1.1'] }, (c) =>
              c.end('from node'),
            )
            .listen(0, () => {
              const c = w.conn(cctx, false, 'localhost', '\x08http/1.1');
              const sock = net.connect(ns.address().port, 'localhost', () => {
                c.hs();
                sock.write(c.drain());
              });
              sock.on('data', (d) => {
                c.feed(d);
                c.hs();
                const t = c.read();
                const o = c.drain();
                if (o.length) sock.write(o);
                if (t.length) {
                  console.log('wasm client, Node server:', String(t), c.info());
                  process.exit();
                }
              });
            });
        })
        .on('error', (e) => {
          console.log(e);
          process.exit(1);
        }),
    );
  });
