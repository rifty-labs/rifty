import type { ParityCase } from '../../src/types.ts';

/** A write to a Unix socket whose other end has closed: which error, by when it went out. Oracle: live Node. */
export default {
  kind: 'http',
  drainCapMs: 9000,
  code: `
const net = require('net'); const hold = setInterval(() => {}, 500); const soon = (ms) => new Promise((ok) => setTimeout(ok, ms));
(async () => { for (const [name, serve, act] of [
  ['closed, then a write', (s) => s.destroy(), async (c) => { await soon(20); c.write('x', (e) => c.said.push('cb ' + (e && e.code))); }],
  ['a write at connect to one that closes', (s) => s.destroy(), async (c) => { c.write('x'); }],
  ['unread at the close', (s) => setTimeout(() => s.destroy(), 20), async (c) => { c.write('x'); }],
  ['unread, then a write past it', (s) => setTimeout(() => s.destroy(), 20), async (c) => { c.write('x'); await soon(40); if (!c.destroyed) c.write('y'); }],
  ['a reply, the close, a write', (s) => { s.end('bye'); s.destroySoon(); }, async (c) => { await soon(20); if (!c.destroyed) c.write('x', (e) => c.said.push('cb ' + (e && e.code))); }],
]) { const s = net.createServer({ allowHalfOpen: true }, serve); await new Promise((ok) => s.listen('w.sock', ok));
  const c = net.connect({ path: 'w.sock', allowHalfOpen: true }); c.said = []; for (const e of ['error', 'end', 'close', 'data']) c.on(e, (x) => c.said.push(e + ' ' + (x && x.message || x)));
  await new Promise((ok) => c.on('connect', ok)); await act(c); await soon(60); console.log(name, c.said.join()); c.destroy(); await new Promise((ok) => s.close(ok)); }
clearInterval(hold); })();`,
} satisfies ParityCase;
