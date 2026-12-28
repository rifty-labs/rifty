import type { ParityCase } from '../../src/types.ts';

/**
 * A WebSocket handshake written by hand into a `net.connect`: bytes behind it, a reader that pauses, who ends the
 * connection and when, a refusal. Left out: a client's `end()` without a Close frame (`net/ws-bridge-close`),
 * a write a refusal leaves behind (`net/own-connection-to-own-server`).
 */
const c: ParityCase = {
  kind: 'http',
  drainCapMs: 30_000,
  expected: /its own connect[\s\S]*refuses, keep-alive/,
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const { setTimeout: nap } = require('node:timers/promises');
    const head = 'GET / HTTP/1.1\\r\\nHost: h\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n' +
      'Sec-WebSocket-Version: 13\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\n\\r\\n';
    const opened = 'HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n' +
      'Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\\r\\n\\r\\n';
    const refusal = (more) => 'HTTP/1.1 401 No\\r\\nContent-Length: 2\\r\\n' + more + '\\r\\nno';
    // The client's "A" and the server's: a bridge may choose another mask.
    const frame = Buffer.from([0x81, 0x81, 1, 2, 3, 4, 64]);
    const message = Buffer.from([0x81, 1, 65]);
    const big = Buffer.concat([Buffer.from([0x82, 127, 0, 0, 0, 0, 0, 3, 0x0d, 0x40]), Buffer.alloc(200000, 7)]);
    const unmask = (bytes) => {
      let text = '';
      for (; bytes.length >= 7; bytes = bytes.subarray(7)) text += String.fromCharCode(bytes[6] ^ bytes[2]);
      return text + bytes.toString('hex');
    };
    const open = (k) => k.write(opened);
    const said = (k, there, text) => new Promise((done) => {
      const look = () => unmask(Buffer.concat(there)) === text && done();
      k.on('data', look);
      look();
    });
    /** server(socket, what it got), client(socket, its first bytes, the row's log). */
    const rows = {
      'a frame in the same write': {
        server: async (k, there) => { open(k); await said(k, there, 'A'); k.end(message); },
        client: (c) => c.write(Buffer.concat([Buffer.from(head), frame])),
      },
      'a frame in the next write': {
        server: async (k, there) => { await nap(20); open(k); await said(k, there, 'A'); k.end(message); },
        client: (c) => { c.write(head); c.write(frame); },
      },
      'three frames before the 101': {
        server: async (k, there) => { await nap(20); open(k); await said(k, there, 'AAA'); k.end(message); },
        client: (c) => { c.write(head); for (let i = 0; i < 3; i++) c.write(frame); },
      },
      'more than there is room for, before the 101': {
        server: async (k, there) => {
          await nap(20);
          open(k);
          await new Promise((done) => {
            const look = () => Buffer.concat(there).length === 80 * 1008 && done();
            k.on('data', look);
            look();
          });
          const all = Buffer.concat(there.splice(0));
          const sorted = Array.from({ length: 80 }, (_, i) => all[i * 1008 + 8] ^ all[i * 1008 + 4]).every((n, i) => n === i);
          k.end(sorted ? message : Buffer.from([0x81, 1, 66]));
        },
        client: (c, first, seen) => {
          c.write(head);
          c.on('drain', () => seen.push('drain'));
          const room = Array.from({ length: 80 }, (_, i) => {
            const long = Buffer.alloc(1008, i);
            long.set([0x82, 0xfe, 3, 0xe8, 0, 0, 0, 0]);
            return c.write(long);
          });
          seen.push('room for ' + room.indexOf(false));
        },
      },
      'a frame after the 101': {
        server: async (k, there) => { open(k); await said(k, there, 'A'); k.end(message); },
        client: (c, first) => { c.write(head); first.then(() => c.write(frame)); },
      },
      'the 101, a frame and the end at once': {
        server: (k) => k.end(Buffer.concat([Buffer.from(opened), message])),
        client: (c) => c.write(head),
      },
      'the same, the client is paused': {
        server: (k) => k.end(Buffer.concat([Buffer.from(opened), message])),
        client: (c, first, seen) => { c.pause(); c.write(head); setTimeout(() => { seen.push('resume'); c.resume(); }, 80); },
      },
      'the client pauses at the 101': {
        server: async (k) => { open(k); await nap(20); k.end(message); },
        client: (c, first, seen) => {
          c.write(head);
          c.once('data', () => { c.pause(); setTimeout(() => { seen.push('resume'); c.resume(); }, 80); });
        },
      },
      'much unread': {
        server: (k) => { open(k); for (let i = 0; i < 5; i++) k.write(big); k.end(); },
        client: (c, first, seen) => { c.pause(); c.write(head); setTimeout(() => { seen.push('resume'); c.resume(); }, 80); },
      },
      'the server destroys at once': { server: (k) => k.destroy(), client: (c) => c.write(head) },
      'the client destroys before the 101': {
        server: async (k) => { await nap(40); if (!k.destroyed) open(k); },
        client: (c) => { c.write(head); setTimeout(() => c.destroy(), 15); },
      },
      'the client destroys after the 101': {
        server: open,
        client: (c, first) => { c.write(head); first.then(() => c.destroy()); },
      },
      'refuses and ends': { server: (k) => k.end(refusal('')), client: (c) => c.write(head) },
      'refuses, close': { server: (k) => k.end(refusal('Connection: close\\r\\n')), client: (c) => c.write(head) },
      'refuses, keep-alive, ends later': {
        server: async (k) => { k.write(refusal('Connection: keep-alive\\r\\n')); await nap(40); k.end(); },
        client: (c, first, seen) => { c.write(head); first.then(() => seen.push('answer')); },
      },
      'refuses, keep-alive, says nothing more': {
        server: (k) => k.write(refusal('Connection: keep-alive\\r\\n')),
        client: async (c, first, seen) => { c.write(head); await first; await nap(60); seen.push('still open ' + !c.destroyed); c.destroy(); },
      },
    };
    (async () => {
      const hold = setInterval(() => {}, 1000); // The runner's drain does not count an open connection.
      const own = net.Socket.prototype.connect;
      for (const title of ['the platform\\'s connect', 'its own connect']) {
        if (title === 'its own connect') net.Socket.prototype.connect = function (...args) { return own.apply(this, args); };
        for (const [name, { server, client }] of Object.entries(rows)) {
          const seen = [];
          const got = [];
          const there = [];
          let peer;
          const s = http.createServer().on('upgrade', (q, k, rest) => {
            peer = k;
            there.push(rest);
            k.on('error', () => {}).on('data', (d) => there.push(d));
            server(k, there);
          });
          await new Promise((done) => s.listen(0, '127.0.0.1', done));
          const c = net.connect(s.address().port, '127.0.0.1');
          const first = new Promise((done) => c.once('data', done));
          c.on('data', (d) => got.push(d));
          c.on('error', (e) => seen.push(e.code)).on('end', () => seen.push('end'));
          const closed = new Promise((done) => c.on('close', (failed) => { seen.push('close ' + failed); done(); }));
          client(c, first, seen);
          await closed;
          const text = Buffer.concat(got).toString('latin1');
          const [status] = text.split('\\r\\n');
          const body = text.slice(text.indexOf('\\r\\n\\r\\n') + 4);
          console.log(title + ', ' + name + ': ' + seen.join(', ') + ' | ' + status + ' ' + (body.length > 9 ? body.length : JSON.stringify(body)) +
            ' | server got ' + JSON.stringify(unmask(Buffer.concat(there))));
          peer?.destroy();
          s.closeAllConnections();
          s.close();
        }
      }
      net.Socket.prototype.connect = own;
      clearInterval(hold);
    })();
  `,
};
export default c;
