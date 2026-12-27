import { expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import { expectedDirect, npmDirect } from './npm-direct.ts';

it('npm direct HTTP carries 15 concurrent bodies, metadata and tarball with and without keep-alive, and releases a queued request on cancellation', async () => {
  const { code, files } = npmDirect();
  const program = { kind: 'http' as const, code, setup: { files }, drainCapMs: 20_000 };
  const node = await runInNode(program, { timeoutMs: 30_000 });
  expect(node.trim()).toBe(expectedDirect);
  expect((await runInRifty(program)).trim()).toBe(node.trim());
}, 60_000);

it('npm drains its own queue onto the new listener after losing a pending connection', async () => {
  const { files } = npmDirect();
  // Rebind the port while the first connect is pending. By number: `listen(0)` draws another (ADR-0671).
  const code = `
    const http = require('node:http');
    const { Agent } = require('@npmcli/agent');
    const hits = [];
    const open = (name, on = 0) => http.createServer((q,r) => {
      hits.push(name + q.url);
      r.end(q.url);
    }).listen(on, '127.0.0.1');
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
      const replacement = open('new', port);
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

it('a direct refusal survives immediate server shutdown and the default npm agent still connects', async () => {
  const { files } = npmDirect();
  const code = `
    const http=require('node:http');
    const {Agent}=require('@npmcli/agent');
    const {HttpsProxyAgent}=require('https-proxy-agent');
    const host='127.0.0.1';
    // The runner's drain counts timers, not sockets.
    const alive=setInterval(()=>{},1000);
    (async()=>{
      for(const mode of ['proxy','default']){
        const events=[];
        const server=http.createServer((q,r)=>{
          events.push(q.method+' '+q.url);
          r.setHeader('Connection','close');
          r.end('ok');
        });
        await new Promise(resolve=>server.listen(0,host,resolve));
        const port=server.address().port;
        const agent=mode==='proxy'?new HttpsProxyAgent('http://'+host+':'+port,{timeout:5000})
          :new Agent();
        await new Promise(resolve=>{
          const req=http.get({agent,host,port,path:'/pkg'},r=>{events.push(r.statusCode);r.resume()});
          req.on('error',e=>{events.push(e.feature||e.message);server.close()});
          req.on('close',()=>{events.push('close');resolve()});
        });
        console.log(mode,events.join(','),agent.totalSocketCount,Object.values(agent.requests).flat().length);
        if(mode==='default')server.close();
        agent.destroy();
      }
      clearInterval(alive);
    })();
  `;
  const output = await runInRifty({ kind: 'http', code, setup: { files }, drainCapMs: 3000 });
  expect(output.trim()).toBe(
    ['proxy net.Socket.write.CONNECT,close 0 0', 'default GET /pkg,200,close 0 0'].join('\n'),
  );
});
