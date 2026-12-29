/**
 * corrupt-input at the network boundary: a piece undici's `socket.write` refuses, in a streamed loopback
 * upload whose source goes on. Never a 200 with the bytes before it: undici closes the body's iterator
 * first (`for await`), so the refusal waits for the source to end, or the caller's abort; the server
 * sees its request reset. Node is the oracle.
 */
import { expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';

const program: ParityCase = {
  kind: 'http',
  nodeFetch: true,
  drainCapMs: 10_000,
  code: `
    const http = require('node:http');
    const seen = new Map();
    const server = http.createServer((req, res) => {
      const parts = [];
      seen.set(req.url, new Promise((resolve) => {
        const got = () => Buffer.concat(parts).toString();
        req.on('data', (d) => parts.push(d));
        req.on('error', (e) => resolve(e.code + ' after ' + JSON.stringify(got())));
        req.on('end', () => { resolve('end ' + JSON.stringify(got())); res.end(); });
      }));
    });
    // \`then\`: what the source does from its third pull on.
    const rows = {
      'bad first piece, source open': { pieces: [42], then: 'more' },
      'bad piece, source open': { pieces: ['a', 42], then: 'more' },
      'bad piece, source never answers again': { pieces: ['a', 42], then: 'pending' },
      'bad piece, source ends': { pieces: ['a', 42], then: 'close' },
      'bad piece, source fails': { pieces: ['a', new ArrayBuffer(1)], then: 'error' },
    };
    server.listen(0, '127.0.0.1', async () => {
      const base = 'http://127.0.0.1:' + server.address().port;
      const lines = [];
      let n = 0;
      for (const [name, { pieces, then }] of Object.entries(rows)) {
        const events = [];
        let pulls = 0;
        const body = new ReadableStream({
          pull(c) {
            pulls++;
            if (pulls <= pieces.length) return c.enqueue(pieces[pulls - 1]);
            if (then === 'close') return c.close();
            if (then === 'error') return c.error(new RangeError('source failed'));
            if (then === 'more' && pulls < 6) return c.enqueue('more');
            return new Promise(() => {});
          },
          cancel(reason) { events.push('source cancelled ' + reason?.name); },
        }, { highWaterMark: 0 });
        const caller = new AbortController();
        const timer = setTimeout(() => { events.push('caller aborts'); caller.abort(); }, 300);
        const path = '/' + n++;
        try {
          const res = await fetch(base + path, { method: 'POST', duplex: 'half', body, signal: caller.signal });
          events.push('status ' + res.status + ' ' + JSON.stringify(await res.text()));
        } catch (e) {
          events.push('THROW ' + e.name + ' ' + e.message + ' | ' + e.cause?.code);
        }
        clearTimeout(timer);
        events.push('pulls ' + pulls);
        lines.push([name, path, events]);
      }
      // A request the server is yet to see arrives before this one's answer.
      await (await fetch(base + '/last')).arrayBuffer();
      for (const [name, path, events] of lines)
        console.log(name + ': ' + events.join('; ') + '; server ' + (await (seen.get(path) ?? 'saw nothing')));
      server.close();
    });
  `,
};

it('a refused piece never ends an upload as sent', { timeout: 60_000 }, async () => {
  const [node, rifty] = await Promise.all([runInNode(program), runInRifty(program)]);
  // The oracle itself: no row answered, every request the server saw was reset.
  expect(node).not.toContain('status');
  expect(node).not.toContain('server end');
  expect(rifty).toBe(node);
});
