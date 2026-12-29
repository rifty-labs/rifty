import { expect, it } from 'vitest';
import { installAbortSignalPatch } from '../../../../packages/io/src/index.ts';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';

function program(body: string) {
  return {
    kind: 'http' as const,
    drainCapMs: 6500,
    code: `
    const http = require('http');
    const host = '127.0.0.1';
    const listen = s => new Promise(r => s.listen(0,host,()=>r(s.address().port)));
    const queued = a => Object.values(a.requests).flat().length;
    const uncaught=e=>console.log('uncaught',e.message);
    process.on('uncaughtException',uncaught);
    (async () => {
      const guard=setTimeout(()=>console.log('stalled'),3500);
      try { ${body} } finally {
        clearTimeout(guard);
        await new Promise(resolve=>setImmediate(resolve));
        process.removeListener('uncaughtException',uncaught);
      }
    })().catch(e=>console.log('failed',e.message));
  `,
  };
}

async function parity(body: string, expected: string, guest = expected) {
  const test = program(body);
  expect((await runInNode(test)).trim()).toBe(expected);
  expect((await runInRifty(test)).trim()).toBe(guest);
}

it('retires an immediately cancelled refused exchange without a late socket error', async () => {
  installAbortSignalPatch();
  await parity(
    `
    const https=require('https'), server=http.createServer(), port=await listen(server);
    await new Promise(r=>server.close(r));
    for(const mode of ['abort','signal','stopper']) {
      const ac=new AbortController();
      if(mode==='signal') ac.abort();
      if(mode==='stopper') ac.signal.addEventListener('abort',e=>e.stopImmediatePropagation());
      const req=https.get({host,port,signal:mode==='abort'?undefined:ac.signal});
      const events=[];
      req.on('socket',()=>events.push('socket')).on('error',e=>events.push(e.code))
         .on('abort',()=>events.push('abort')).on('close',()=>events.push('close'));
      const closed=new Promise(r=>req.on('close',r));
      if(mode==='abort')req.abort();
      if(mode==='stopper')ac.abort();
      await closed;
      // Drain the deferred connect failure behind a real subsequent request.
      const next=http.createServer((q,s)=>s.end()), nextPort=await listen(next);
      await new Promise(resolve=>http.get({host,port:nextPort},r=>{r.resume();r.on('end',resolve)}));
      next.close();
      console.log(events.join(','),https.globalAgent.totalSocketCount);
    }
  `,
    'close,abort 0\nABORT_ERR,close 0\nABORT_ERR,close 0',
  );
});

it('freezes the target with the headers and respects Connection suppression', async () => {
  await parity(
    `
    const server=http.createServer((q,s)=>s.end(q.url+' '+(q.headers.connection||'-')));
    const port=await listen(server);
    for(const mode of ['before','end','flush','remove','suppress','explicit']) {
      const headers={Host:host};
      if(mode==='explicit') headers.Connection='close';
      const q=http.request({host,port,path:'/a',headers,setDefaultHeaders:!['suppress','explicit'].includes(mode)});
      const result=new Promise(resolve=>q.on('response',r=>{
        let body='';r.on('data',c=>body+=c);r.on('end',()=>resolve(r.statusCode+' '+body));
      }));
      if(mode==='remove') q.removeHeader('connection');
      if(mode==='flush') q.flushHeaders();
      if(mode==='end') q.end();
      if(['before','end','flush'].includes(mode)) q.path='/b';
      if(mode!=='end') q.end();
      console.log(await result);
    }
    server.close();
  `,
    '200 /b keep-alive\n200 /a keep-alive\n200 /a keep-alive\n200 /a -\n200 /a -\n200 /a close',
  );
});

it.each(['upgrade', 'unhandled', 'no-listeners', 'reject', 'disconnect'])(
  'releases one slot at WebSocket %s',
  async (mode) => {
    const outcome = mode === 'reject' ? '403' : 'ECONNRESET';
    const ignored = mode === 'unhandled' || mode === 'no-listeners';
    const success = ignored
      ? 'socket 1\npending 1\nclose 0\nnext 1 0\n200 done'
      : 'socket 1\npending 1\n101 0\nnext 1 0\nclose\n200 open';
    await parity(
      `
    const agent=new http.Agent({keepAlive:true,maxSockets:1});
    const server=http.createServer((q,s)=>s.end('OK'));
    let peer, upgraded;
    server.on('upgrade',(req,s)=>{
      peer=s;
      console.log('pending',agent.totalSocketCount);
      s.on('error',()=>{});
      if('${mode}'==='disconnect') return s.destroy();
      if('${mode}'==='reject') return s.end('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n');
      s.write('HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\\r\\n\\r\\n');
    });
    const opts={host,port:await listen(server),agent};
    const req=http.get({...opts,headers:{Connection:'Upgrade',Upgrade:'websocket','Sec-WebSocket-Version':'13','Sec-WebSocket-Key':'dGhlIHNhbXBsZSBub25jZQ=='}});
    req.on('socket',()=>console.log('socket',agent.totalSocketCount));
    await new Promise(resolve=>{
      function next(){
        http.get(opts,r=>{
          r.resume();r.on('end',()=>{
            console.log(r.statusCode,upgraded ? (upgraded.destroyed?'closed':'open') : 'done');
            resolve();
          });
        }).on('error',e=>console.log('next error',e.code));
        console.log('next',agent.totalSocketCount,queued(agent));
      }
      if(!${ignored})req.on('upgrade',(r,s)=>{upgraded=s;console.log(r.statusCode,agent.totalSocketCount);next()});
      req.on('response',r=>{r.resume();console.log(r.statusCode)});
      if('${mode}'!=='no-listeners')req.on('error',e=>console.log(e.code||e.message));
      req.on('close',()=>{
        console.log(${ignored}?'close '+agent.totalSocketCount:'close');
      });
      if('${mode}'!=='upgrade') req.once('close',()=>setImmediate(next));
    });
    upgraded?.destroy();peer?.destroy();server.close();agent.destroy();
  `,
      mode === 'upgrade' || ignored
        ? success
        : `socket 1\npending 1\n${outcome}\nclose\nnext 1 0\n200 done`,
    );
  },
  15000,
);

// Two releases happen before either delayed completion. Node can reuse its
// first sockets; Connection: close also exercises replacement on Node.
it.each(['keep-alive', 'close'])(
  'claims each queued exchange once (%s)',
  async (connection) => {
    await parity(
      `
    const hits=[],pending=[],created=[];
    const server=http.createServer((q,s)=>{hits.push(q.url);s.end('ok')});
    const port=await listen(server);
    let releases=0, calls=0;
    class Delayed extends http.Agent {
      createSocket(q,o,cb) {
        created.push(q.path);
        super.createSocket(q,o,cb);
      }
      createConnection(o,done){
        const s=super.createConnection(o);
        if(++calls<=2 || releases>=2) return s;
        pending.push(()=>done(null,s));
      }
      removeSocket(s,o){
        try{super.removeSocket(s,o)}finally{
          if(++releases===2) for(const finish of pending.splice(0)) finish();
        }
      }
    }
    const agent=new Delayed({keepAlive:true,maxSockets:2});
    await Promise.all(['/a','/b','/c','/d','/e'].map(path=>new Promise(resolve=>{
      const q=http.get({agent,host,port,path,headers:{Connection:'${connection}'}},r=>r.resume());
      q.on('error',e=>console.log(e.message)).on('close',resolve);
    })));
    console.log(hits.sort().join(','),queued(agent));
    console.log(created.join(','));
    agent.destroy();server.close();
  `,
      `/a,/b,/c,/d,/e 0\n${connection === 'close' ? '/a,/b,/c,/c,/e' : '/a,/b'}`,
      '/a,/b,/c,/d,/e 0\n/a,/b,/c,/d,/e',
    );
  },
  12000,
);

it.each(['error', 'cancel'])(
  'maxTotalSockets releases the next origin only on a real release after %s',
  async (mode) => {
    const test = program(`
    const hits=[];
    const serve=()=>http.createServer((q,s)=>{hits.push(q.url);s.end('ok')});
    const one=serve(),two=serve(), first=await listen(one), second=await listen(two);
    const log=[];
    let count=0, middle;
    class A extends http.Agent{
      createConnection(o,done){
        if(++count!==2) return super.createConnection(o);
        if('${mode}'==='error') return void setImmediate(()=>done(Object.assign(new Error('rejected'),{code:'EWRAPPED'})));
        const s=super.createConnection(o);
        middle.destroy();
        setImmediate(()=>done(null,s));
      }
    }
    const agent=new A({maxTotalSockets:1});
    function get(path,port) {
      const q=http.get({agent,host,port,path,headers:{Connection:'close'}},r=>{log.push(path+r.statusCode);r.resume()});
      q.on('error',e=>log.push(path+e.code));
      return q;
    }
    const start=get('/a',first);middle=get('/b',first);
    const last=get('/c',second);
    const closed=q=>new Promise(resolve=>q.on('close',resolve));
    const [a,b,c]=[start,middle,last].map(closed);
    async function report(){
      await new Promise(resolve=>setImmediate(resolve));
      const waiting=Object.values(agent.requests).flat().map(q=>q.path+':'+q.destroyed);
      console.log(hits.join(','),log.join(','),agent.totalSocketCount,waiting.join(',')||'-');
    }
    if('${mode}'==='error'){
      await Promise.all([a,b]);
      await report();
      const d=closed(get('/d',second));
      await Promise.all([d,c]);
    } else await Promise.all([a,b,c]);
    await report();
    agent.destroy();one.close();two.close();
  `);
    const expected =
      mode === 'cancel'
        ? '/a,/c /a200,/bECONNRESET,/c200 0 -'
        : '/a /a200,/bEWRAPPED 0 /b:true,/c:false\n/a,/d,/c /a200,/bEWRAPPED,/d200,/c200 0 /b:true';
    expect((await runInNode(test)).trim()).toBe(expected);
    // ADR-0600. Keep the live waiter's order without replaying the failed exchange.
    expect((await runInRifty(test)).trim()).toBe(
      expected.replace('/b:true,', '').replace('/b:true', '-'),
    );
  },
);

it("an upgrade over the agent's own connection goes to the server it connected to", async () => {
  await parity(
    `
    const target=http.createServer(), other=http.createServer();
    const port=await listen(target), connected=await listen(other);
    const agent=new http.Agent({maxSockets:1});
    agent.createConnection=o=>require('net').connect({...o,port:connected});
    const events=[];
    let peer;
    for(const server of [target,other]) server.on('upgrade',(q,s)=>{
      peer=s;
      events.push(server===other?'connected':'target');
      s.write('HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\\r\\n\\r\\n');
    });
    try {
      await new Promise(resolve=>{
        const req=http.get({agent,host,port,path:'/chat',headers:{Connection:'Upgrade',Upgrade:'websocket',
          'Sec-WebSocket-Key':'dGhlIHNhbXBsZSBub25jZQ==','Sec-WebSocket-Version':'13'}});
        req.on('error',e=>events.push(e.feature||e.message));
        req.on('upgrade',(r,s)=>{ events.push(r.statusCode);s.destroy(); });
        req.on('close',()=>{events.push('close');resolve()});
      });
      console.log(events.join(','),agent.totalSocketCount,queued(agent));
    } finally {peer?.destroy();target.close();other.close();agent.destroy()}
    `,
    'connected,101,close 0 0',
  );
});

it.each(['get', 'upgrade'])(
  'a connection whose port has another server by now is lost: %s',
  async (kind) => {
    await parity(
      `
    const events=[];
    const make=name=>http.createServer((q,r)=>{events.push(name+' request');r.end()}).on('upgrade',(q,s)=>{
      events.push(name+' upgrade');
      s.end('HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\\r\\n\\r\\n');
    });
    const first=make('first'), next=make('next');
    const port=await listen(first);
    const socket=require('net').connect(port,host);
    await new Promise(resolve=>socket.once('connect',resolve));
    await new Promise(resolve=>setTimeout(resolve,20));
    first.close();first.closeAllConnections();
    await new Promise(resolve=>next.listen(port,host,resolve));
    const headers='${kind}'==='get'?{}:{Connection:'Upgrade',Upgrade:'websocket',
      'Sec-WebSocket-Key':'dGhlIHNhbXBsZSBub25jZQ==','Sec-WebSocket-Version':'13'};
    await new Promise(resolve=>{
      const req=http.get({host,port,path:'/',headers,createConnection:()=>socket});
      req.on('error',e=>events.push(e.code));
      req.on('upgrade',(r,s)=>{events.push(r.statusCode);s.destroy()});
      req.on('response',r=>{events.push(r.statusCode);r.resume()});
      req.on('close',resolve);
    });
    console.log(events.join(','));
    next.close();next.closeAllConnections();
    `,
      'ECONNRESET',
    );
  },
);
