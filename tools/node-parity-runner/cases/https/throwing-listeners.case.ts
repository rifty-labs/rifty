import type { ParityCase } from '../../src/types.ts';
import { pemKeys } from '../crypto/pem-keys.ts';

/** What a listener throws amid TLS reaches `uncaughtException`, and ends neither TLS nor `node:crypto`. */
export default {
  kind: 'http',
  drainCapMs: 20_000,
  setup: { files: pemKeys('agent1-key', 'agent1-cert', 'ca1-cert') },
  code: `
    const https = require('node:https');
    const tls = require('node:tls');
    const crypto = require('node:crypto');
    const read = (name) => require('node:fs').readFileSync(name + '.pem');
    const key = read('agent1-key');
    const ca = read('ca1-cert');
    const hold = setInterval(() => {}, 1000);
    process.on('uncaughtException', (e) => console.log('uncaught', e.message));
    const within = (ms, wait) => Promise.race([wait, new Promise((ok) => setTimeout(ok, ms, 'nothing'))]);
    const server = https.createServer({ key, cert: read('agent1-cert') }, (req, res) => {
      if (req.url === '/throws') { setTimeout(() => req.socket.destroy(), 20); throw new Error('handler'); }
      res.end('fine');
    });
    server.listen(0, async () => {
      const { port } = server.address();
      const get = (path, options) => new Promise((ok) => {
        https.get({ port, path, agent: false, rejectUnauthorized: false, ...options }, async (res) => ok(String(await res.toArray()))).on('error', (e) => ok(e.code));
      });
      for (const path of ['/a', '/throws', '/b']) console.log(path, await get(path));
      const strict = { ca, rejectUnauthorized: true, checkServerIdentity() { throw new Error('identity'); } };
      console.log(await within(100, get('/c', strict)), await get('/d'));
      const c = tls.connect({ port, ca, servername: 'agent1' }, () => { throw new Error('connected'); }).on('error', () => {});
      await within(100, new Promise((ok) => c.on('close', ok)));
      c.destroy();
      console.log(await get('/e'), crypto.sign('sha256', Buffer.from('a'), key).length);
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = 0;
      console.log(await get('/f', { rejectUnauthorized: undefined }));
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      server.closeAllConnections();
      server.close();
      clearInterval(hold);
    });
  `,
} satisfies ParityCase;
