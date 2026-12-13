import { expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import { expectedDirect, npmDirect } from './npm-direct.ts';

it('npm direct HTTP carries 15 concurrent bodies, metadata and the original tarball, and releases a queued request on cancellation', async () => {
  const { code, files } = npmDirect();
  const program = { kind: 'http' as const, code, setup: { files }, drainCapMs: 20_000 };
  const node = await runInNode(program, { timeoutMs: 30_000 });
  expect(node.trim()).toBe(expectedDirect);
  expect((await runInRifty(program)).trim()).toBe(node.trim());
}, 60_000);

it('npm drains its own queue onto the new listener after losing a pending connection', async () => {
  const { files } = npmDirect();
  // Rifty reuses a released ephemeral port immediately. Rebind while the first connect is pending.
  const code = `
    const http = require('node:http');
    const { Agent } = require('@npmcli/agent');
    const hits = [];
    const open = name => http.createServer((q,r) => {
      hits.push(name + q.url);
      r.end(q.url);
    }).listen(0, '127.0.0.1');
    const original = open('old');
    const port = original.address().port;
    const agent = new Agent({maxSockets:1});
    const call = path => new Promise(resolve => {
      let result;
      const req = http.get({host:'127.0.0.1',port,path,agent}, r => {
        let body = '';
        r.on('data', c => body += c);
        r.on('end', () => result = body);
      });
      req.on('error', e => result = e.feature || e.code);
      req.on('close', () => resolve(result));
    });
    (async () => {
      const replies = Promise.all(['/first','/two','/three'].map(call));
      await Promise.resolve();
      original.close();
      const replacement = open('new');
      try {
        console.log(replacement.address().port === port, (await replies).join(','), hits.join(','),
          agent.totalSocketCount, Object.values(agent.requests).flat().length,
          Object.values(agent.sockets).flat().length, Object.values(agent.freeSockets).flat().length);
      } finally { agent.destroy(); replacement.close(); }
    })();
  `;
  const program = { kind: 'http' as const, code, setup: { files }, drainCapMs: 20_000 };
  expect((await runInRifty(program)).trim()).toBe(
    'true ECONNRESET,/two,/three new/two,new/three 0 0 0 0',
  );
});
