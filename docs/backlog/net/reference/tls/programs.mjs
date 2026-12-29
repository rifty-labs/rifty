// The programs of ADR-0739's table: files, and the lines run in each project.
const cert = `const s=require('selfsigned').generate([{name:'commonName',value:'localhost'}],{keySize:2048,days:30,algorithm:'sha256',extensions:[{name:'subjectAltName',altNames:[{type:2,value:'localhost'},{type:7,ip:'127.0.0.1'}]}]});require('fs').writeFileSync('key.pem',s.private);require('fs').writeFileSync('cert.pem',s.cert);console.log('cert ok');`;
const probe = `const https=require('https');const [,,port,path='/']=process.argv;https.get({port,path,host:'localhost',rejectUnauthorized:false},(r)=>{const s=r.socket,h=[r.statusCode,s.getProtocol?.(),s.authorized,String(s.authorizationError)];let b='';r.on('data',d=>b+=d).on('end',()=>{console.log(...h,b.length>0);process.exit()})}).on('error',e=>{console.log('ERR',e.code,e.message);process.exit(1)});`;
const vite = {
  'index.html': '<h1>hi</h1><script type="module" src="/m.js"></script>',
  'm.js': 'console.log(1)',
};
const ss = { selfsigned: '^3' };
export default [
  {
    name: 'vite-basic-ssl',
    pkg: {
      name: 'a',
      private: true,
      type: 'module',
      devDependencies: { vite: '^7', '@vitejs/plugin-basic-ssl': '^2' },
    },
    files: {
      ...vite,
      'vite.config.js': `import ssl from '@vitejs/plugin-basic-ssl'; export default { plugins: [ssl()], server: { port: 5199 } };`,
      'probe.cjs': probe,
    },
    steps: [{ serve: 'npx vite', port: 5199, tls: true, clients: ['node probe.cjs 5199'] }],
  },
  {
    name: 'vite-server-https',
    pkg: { name: 'a', private: true, devDependencies: { vite: '^7' }, dependencies: ss },
    files: {
      ...vite,
      'cert.cjs': cert,
      'vite.config.mjs': `import fs from 'node:fs'; export default { server: { port: 5198, https: { key: fs.readFileSync('key.pem'), cert: fs.readFileSync('cert.pem') } } };`,
      'probe.cjs': probe,
    },
    steps: [
      { run: 'node cert.cjs' },
      { serve: 'npx vite', port: 5198, tls: true, clients: ['node probe.cjs 5198'] },
    ],
  },
  {
    name: 'next-https',
    pkg: {
      name: 'a',
      private: true,
      dependencies: { next: '^16', react: '^19', 'react-dom': '^19' },
    },
    files: { 'pages/index.js': 'export default () => <h1>hi</h1>', 'probe.cjs': probe },
    steps: [
      {
        serve: 'npx next dev --webpack --experimental-https -p 3199',
        port: 3199,
        tls: true,
        clients: ['node probe.cjs 3199'],
      },
    ],
  },
  {
    name: 'next-https-own-cert',
    pkg: {
      name: 'a',
      private: true,
      dependencies: { next: '^16', react: '^19', 'react-dom': '^19', ...ss },
    },
    files: {
      'pages/index.js': 'export default () => <h1>hi</h1>',
      'cert.cjs': cert,
      'probe.cjs': probe,
    },
    steps: [
      { run: 'node cert.cjs' },
      {
        serve:
          'npx next dev --webpack --experimental-https --experimental-https-key key.pem --experimental-https-cert cert.pem -p 3199',
        port: 3199,
        tls: true,
        clients: ['node probe.cjs 3199'],
      },
    ],
  },
  {
    name: 'wds-https',
    pkg: {
      name: 'a',
      private: true,
      devDependencies: { webpack: '^5', 'webpack-cli': '^6', 'webpack-dev-server': '^5' },
    },
    files: {
      'src/index.js': 'console.log(1)',
      'public/index.html': '<h1>hi</h1><script src="main.js"></script>',
      'webpack.config.js': 'module.exports={mode:"development"}',
      'probe.cjs': probe,
    },
    steps: [
      {
        serve: 'npx webpack serve --server-type https --port 8443',
        port: 8443,
        tls: true,
        clients: ['node probe.cjs 8443'],
      },
    ],
  },
  {
    name: 'http-server-S',
    pkg: { name: 'a', private: true, dependencies: { 'http-server': '^14', ...ss } },
    files: { 'index.html': '<h1>hi</h1>', 'cert.cjs': cert, 'probe.cjs': probe },
    steps: [
      { run: 'node cert.cjs' },
      {
        serve: 'npx http-server -S -C cert.pem -K key.pem -p 8081',
        port: 8081,
        tls: true,
        clients: ['node probe.cjs 8081'],
      },
    ],
  },
  {
    name: 'express-https',
    pkg: {
      name: 'a',
      private: true,
      dependencies: { express: '^5', 'express-session': '^1', ...ss },
    },
    files: {
      'cert.cjs': cert,
      'app.cjs': `const e=require('express')();e.set('trust proxy',1);e.use(require('express-session')({secret:'x',resave:false,saveUninitialized:true,cookie:{secure:true}}));e.get('/',(q,r)=>r.json({secure:q.secure,protocol:q.protocol,enc:q.socket.encrypted,cookieSet:true}));require('https').createServer({key:require('fs').readFileSync('key.pem'),cert:require('fs').readFileSync('cert.pem')},e).listen(3443,()=>console.log('up'));`,
      'probe.cjs': probe,
    },
    steps: [
      { run: 'node cert.cjs' },
      { serve: 'node app.cjs', port: 3443, tls: true, clients: ['node probe.cjs 3443'] },
    ],
  },
  {
    name: 'https-clients',
    pkg: {
      name: 'a',
      private: true,
      dependencies: {
        express: '^5',
        ...ss,
        supertest: '^7',
        undici: '^7',
        axios: '^1',
        got: '^11',
        ws: '^8',
        'node-fetch': '^2',
      },
    },
    files: {
      'cert.cjs': cert,
      't.cjs': `const fs=require('fs'),https=require('https'),tls=require('tls');const key=fs.readFileSync('key.pem'),cert=fs.readFileSync('cert.pem');
const app=require('express')();app.get('/',(q,r)=>r.json({secure:q.secure}));const T=async(n,f)=>{try{console.log(n,await Promise.race([f(),new Promise((_,x)=>setTimeout(()=>x(new Error('timeout')),8000))]))}catch(e){console.log(n,'ERR',e.code??e.name,String(e.message).split('\\n')[0].slice(0,160),e.cause?.code??'')}};
(async()=>{let s;await T('listen',async()=>{s=https.createServer({key,cert},app);await new Promise((ok,no)=>s.on('error',no).listen(0,ok));return 'ok'});const port=s?.address()?.port??1;const url='https://localhost:'+port+'/';const {WebSocketServer,WebSocket}=require('ws');if(s)new WebSocketServer({server:s}).on('connection',(w)=>w.send('hi'));
await T('https.get ca',()=>new Promise((ok,no)=>https.get(url,{ca:cert},(r)=>{r.resume();ok([r.statusCode,r.socket.authorized,r.socket.getPeerCertificate().subject?.CN,r.socket.getProtocol()])}).on('error',no)));
await T('https.get strict',()=>new Promise((ok,no)=>https.get(url,(r)=>{r.resume();ok(r.statusCode)}).on('error',no)));
await T('https.get lax',()=>new Promise((ok,no)=>https.get(url,{rejectUnauthorized:false},(r)=>{r.resume();ok([r.statusCode,r.socket.authorized,r.socket.authorizationError])}).on('error',no)));
await T('supertest',async()=>{const r=await require('supertest')(s).get('/').trustLocalhost();return [r.status,r.body.secure]});
await T('supertest app http2:false url',async()=>{const r=await require('supertest')(url).get('/').ca(cert);return r.status});
await T('axios',async()=>(await require('axios').get(url,{httpsAgent:new https.Agent({ca:cert})})).data);
await T('got',async()=>(await require('got')(url,{https:{certificateAuthority:cert}}).json()));
await T('node-fetch',async()=>(await (await require('node-fetch')(url,{agent:new https.Agent({ca:cert})})).json()));
await T('undici',async()=>{const u=require('undici');const r=await u.request(url,{dispatcher:new u.Agent({connect:{ca:cert}})});return r.body.json()});
await T('fetch strict',async()=>(await fetch(url)).status);
await T('fetch NODE_TLS_REJECT_UNAUTHORIZED=0',async()=>{process.env.NODE_TLS_REJECT_UNAUTHORIZED='0';return (await fetch(url)).json()});
process.env.NODE_TLS_REJECT_UNAUTHORIZED='1';
await T('wss',()=>new Promise((ok,no)=>new WebSocket(url.replace('https','wss'),{ca:cert}).on('message',(m)=>ok(String(m))).on('error',no)));
await T('tls raw',()=>new Promise((ok,no)=>{const e=tls.createServer({key,cert},(c)=>c.pipe(c));e.listen(0,()=>{const c=tls.connect(e.address().port,'localhost',{ca:cert},()=>{c.write('echo')});c.on('data',(d)=>{ok([String(d),c.getCipher().name,c.authorized]);c.end()}).on('error',no)})}));
await T('mTLS',()=>new Promise((ok,no)=>{const e=https.createServer({key,cert,ca:cert,requestCert:true},(q,r)=>r.end(JSON.stringify([q.socket.authorized,q.socket.getPeerCertificate().subject?.CN])));e.listen(0,()=>https.get({port:e.address().port,host:'localhost',ca:cert,key,cert},(r)=>r.on('data',(d)=>ok(String(d)))).on('error',no))}));
await T('h2 secure',()=>new Promise((ok,no)=>{const h=require('http2');const e=h.createSecureServer({key,cert,allowHTTP1:true},(q,r)=>r.end(q.httpVersion));e.listen(0,()=>{const c=h.connect('https://localhost:'+e.address().port,{ca:cert});c.on('error',no);const q=c.request({':path':'/'});let b='';q.on('data',(d)=>b+=d).on('end',()=>{ok([b,c.alpnProtocol]);c.close()}).on('error',no)})}));
process.exit()})();`,
    },
    steps: [{ run: 'node cert.cjs' }, { run: 'node t.cjs' }],
  },
  {
    name: 'mocks',
    pkg: {
      name: 'a',
      private: true,
      dependencies: { nock: '^14', msw: '^2', axios: '^1', got: '^11' },
    },
    files: {
      't.cjs': `const https=require('https');const T=async(n,f)=>{try{console.log(n,await Promise.race([f(),new Promise((_,x)=>setTimeout(()=>x(new Error('timeout')),8000))]))}catch(e){console.log(n,'ERR',e.code??e.name,String(e.message).split('\\n')[0].slice(0,160))}};
const get=(u)=>new Promise((ok,no)=>https.get(u,(r)=>{let b='';r.on('data',d=>b+=d).on('end',()=>ok([r.statusCode,b,r.socket.encrypted,r.socket.authorized]))}).on('error',no));
(async()=>{const nock=require('nock');nock('https://api.example.com').persist().get('/a').reply(200,'mock');await T('nock https.get',()=>get('https://api.example.com/a'));await T('nock axios',async()=>(await require('axios').get('https://api.example.com/a')).data);await T('nock got',async()=>(await require('got')('https://api.example.com/a')).body);await T('nock fetch',async()=>(await fetch('https://api.example.com/a')).text());nock.restore();
const {setupServer}=require('msw/node');const {http,HttpResponse}=require('msw');const s=setupServer(http.get('https://api.example.com/b',()=>HttpResponse.text('msw')));s.listen();await T('msw https.get',()=>get('https://api.example.com/b'));await T('msw fetch',async()=>(await fetch('https://api.example.com/b')).text());await T('msw axios',async()=>(await require('axios').get('https://api.example.com/b')).data);process.exit()})();`,
    },
    steps: [{ run: 'node t.cjs' }],
  },
  {
    name: 'fastify-koa-h2',
    pkg: { name: 'a', private: true, dependencies: { fastify: '^5', koa: '^3', ...ss } },
    files: {
      'cert.cjs': cert,
      't.cjs': `const fs=require('fs'),https=require('https');const o={key:fs.readFileSync('key.pem'),cert:fs.readFileSync('cert.pem')};const get=(port)=>new Promise((ok,no)=>https.get({port,host:'localhost',ca:o.cert},(r)=>{let b='';r.on('data',d=>b+=d).on('end',()=>ok([r.statusCode,b,r.httpVersion]))}).on('error',no));const T=async(n,f)=>{try{console.log(n,await f())}catch(e){console.log(n,'ERR',e.code??e.name,String(e.message).split('\\n')[0].slice(0,160))}};
(async()=>{await T('fastify https',async()=>{const f=require('fastify')({https:o});f.get('/',async(q)=>({p:q.protocol}));await f.listen({port:0});return get(f.server.address().port)});await T('fastify http2',async()=>{const f=require('fastify')({http2:true,https:{...o,allowHTTP1:true}});f.get('/',async(q)=>({p:q.protocol}));await f.listen({port:0});return get(f.server.address().port)});await T('koa',async()=>{const K=new(require('koa'))();K.use((c)=>{c.body={s:c.secure,p:c.protocol}});const s=https.createServer(o,K.callback());await new Promise(r=>s.listen(0,r));return get(s.address().port)});process.exit()})();`,
    },
    steps: [{ run: 'node cert.cjs' }, { run: 'node t.cjs' }],
  },
  {
    name: 'certs',
    pkg: {
      name: 'a',
      private: true,
      dependencies: { selfsigned: '^5', 'node-forge': '^1', mkcert: '^3', '@peculiar/x509': '^1' },
    },
    files: {
      't.cjs': `const T=async(n,f)=>{try{console.log(n,await f())}catch(e){console.log(n,'ERR',e.code??e.name,String(e.message).split('\\n')[0].slice(0,160))}};const c=require('crypto');
(async()=>{let pem;await T('selfsigned5',async()=>{const s=await require('selfsigned').generate([{name:'commonName',value:'localhost'}],{keySize:2048});pem=s.cert;return Object.keys(s).join()});await T('mkcert',async()=>{const m=require('mkcert');const ca=await m.createCA({organization:'x',countryCode:'NP',state:'B',locality:'K',validity:365});const x=await m.createCert({ca:{key:ca.key,cert:ca.cert},domains:['localhost'],validity:365});return Object.keys(x).join()});await T('X509Certificate',async()=>{const x=new c.X509Certificate(pem);return [x.subject,x.ca,x.checkHost('localhost'),x.verify(x.publicKey)]});})();`,
    },
    steps: [{ run: 'node t.cjs' }],
  },
];
