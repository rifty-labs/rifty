// HTTPS servers that end a connection at a chosen phase of a request (#2201). The same file under
// Node and in rifty; `page.js` asks them from a page. One port per scene: its pool is its own.
// - reused: the fault on a connection that served a request before, once per id
// - fresh: every answer closes its connection, so the fault is on a new one
// - pool: every request on a reused connection is dropped, until one comes on a new one
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, `${name}.pem`));
const [key, cert] = [read('agent1-key'), read('agent1-cert')];
const base = Number(process.argv[2]);
const scenes = ['reused', 'fresh', 'pool'];
const seen = [];
const served = new WeakMap();
const faulted = new Set();
const holds = [];

function fault(socket, name, res) {
  if (name === '/drop') return socket.destroy();
  if (name === '/head-part') return socket.end('HTTP/1.1 200 OK\r\nContent-Le');
  res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '10' });
  if (name === '/body-part') res.write('part');
  else res.flushHeaders();
  socket.end();
}

function handle(scene, req, res, body) {
  const { socket } = req;
  const n = (served.get(socket) ?? 0) + 1;
  served.set(socket, n);
  const { pathname, searchParams } = new URL(req.url, 'https://localhost');
  const id = searchParams.get('id') ?? '';
  if (scene === 'fresh') res.setHeader('connection', 'close');
  if (pathname === '/') return res.end('<p>page</p>');
  if (pathname === '/seen') return res.end(JSON.stringify(seen.splice(0)));
  const expect = req.headers.expect ? ` expect=${req.headers.expect}` : '';
  // Which of three at once comes on which connection is the client's to choose.
  const on = pathname === '/hold' ? '' : ` on ${n > 1 ? 'reused' : 'new'}`;
  seen.push(
    `${scene} ${req.method} ${pathname}${id && `#${id}`}${body && ` ${body}`}${expect}${on}`,
  );
  if (pathname === '/hold') {
    holds.push(res);
    if (holds.length === 3) for (const each of holds.splice(0)) each.end('held');
    return;
  }
  const faults = scene === 'fresh' ? n === 1 : n > 1;
  if (pathname !== '/ok' && faults && (scene === 'pool' || !faulted.has(`${scene}${id}`))) {
    faulted.add(`${scene}${id}`);
    return fault(socket, pathname, res);
  }
  // Its server lets an idle connection go before the next request.
  if (searchParams.has('close')) res.on('finish', () => socket.end());
  res.setHeader('content-type', 'text/plain');
  res.end(`ok ${req.method}${body && ` ${body}`}`);
}

let listening = 0;
for (const [i, scene] of scenes.entries()) {
  const server = https.createServer({ key, cert }, (req, res) => {
    // The whole request first: a fault comes after the server has it.
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (part) => {
      body += part;
    });
    req.on('end', () => handle(scene, req, res, body));
  });
  server.listen(base + i, () => {
    if (++listening === scenes.length) console.log(`listening ${base}`);
  });
}
