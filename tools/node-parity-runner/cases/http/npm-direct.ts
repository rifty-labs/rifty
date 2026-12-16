import { readFileSync } from 'node:fs';
import { npmTreeFiles } from '../../src/npm-tree-files.ts';

/** Same offline registry and original npm 11.21.3 agent tree in both parity and Chromium. */
export function npmDirect() {
  const fixture = new URL('../../fixtures/npm/npm-agents/', import.meta.url);
  const files = npmTreeFiles(fixture, 'tree');
  const manifest = files['node_modules/ms/package.json'];
  const archive = readFileSync(new URL('packages/ms-2.1.3.tgz', fixture), 'base64');
  const code = `
    const http = require('node:http');
    const { Agent, getAgent } = require('@npmcli/agent');
    const manifest = ${JSON.stringify(manifest)};
    const archive = ${JSON.stringify(archive)};
    const pending = [];
    const hits = [];
    const server = http.createServer((req, res) => {
      hits.push(req.url);
      if (req.url === '/ms') return res.end(manifest);
      if (req.url === '/ms/-/ms-2.1.3.tgz') return res.end(Buffer.from(archive, 'base64'));
      if (req.url === '/after') return res.end('live');
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => {
        pending.push(() => res.end([req.method, req.url, req.headers['x-id'], body].join(' ')));
        if (pending.length === 15) pending.reverse().forEach(send => send());
      });
    });
    server.listen(0, '127.0.0.1', async () => {
      const base = 'http://127.0.0.1:' + server.address().port;
      const agent = getAgent(base, { noProxy: '127.0.0.1' });
      const limited = new Agent({ maxSockets: 1 });
      const oneShot = new Agent({ keepAlive: false });
      const call = (path, owner, id, signal) => new Promise((resolve, reject) => {
        const events = [];
        const req = http.request(base + path, {
          agent: owner, signal, method: id ? 'POST' : 'GET', headers: id ? { 'x-id': id } : {}
        });
        let data = [];
        req.on('socket', s => events.push('socket-' + s.connecting));
        req.on('finish', () => events.push('finish'));
        req.on('response', res => {
          events.push('response-' + res.statusCode);
          res.on('data', chunk => data.push(chunk));
          res.on('error', reject);
          res.on('end', () => events.push('end'));
        });
        req.on('error', e => signal ? events.push(e.code) : reject(e));
        req.on('close', () => {
          events.push('close');
          if (signal) return resolve(events.join(','));
          if (req.agent !== owner || events.join(',') !== 'socket-false,finish,response-200,end,close')
            return reject(Error(path + ' ' + events.join(',')));
          resolve(Buffer.concat(data));
        });
        req.end(id ? 'body-' + id : undefined);
      });
      try {
        const replies = await Promise.all(Array.from({ length: 15 }, (_, i) =>
          call('/echo/' + (i+1), agent, String(i+1))));
        for (const [i, reply] of replies.entries()) {
          const n = i + 1;
          if (String(reply) !== 'POST /echo/' + n + ' ' + n + ' body-' + n) throw Error(String(reply));
        }
        const packages = [];
        for (const owner of [agent, oneShot]) {
          const pkg = JSON.parse(await call('/ms', owner));
          const bytes = await call('/ms/-/' + pkg.name + '-' + pkg.version + '.tgz', owner);
          if (bytes.toString('base64') !== archive) throw Error('archive mismatch');
          packages.push([pkg.name, pkg.version, bytes.length].join(' '));
        }
        const ac = new AbortController();
        const aborted = call('/cancelled', limited, null, ac.signal);
        const next = call('/after', limited);
        ac.abort();
        console.log(packages.join(' / '), replies.length, await aborted, String(await next),
          hits.length, hits.includes('/cancelled'));
      } catch (e) {
        console.log('FAILED ' + e.stack);
      } finally {
        agent.destroy();
        limited.destroy();
        oneShot.destroy();
        server.close();
      }
    });
  `;
  return { code, files };
}

export const expectedDirect = 'ms 2.1.3 2967 / ms 2.1.3 2967 15 ABORT_ERR,close live 20 false';
