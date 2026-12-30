// `unref()` and `ref()` of a request's socket, to a server of another process.
const http = require('node:http');
const { fork } = require('node:child_process');

const HOW = {
  plain: () => get('/late'),
  ref: () => get('/late', (socket) => console.log(socket.ref() === socket)),
  unref: () => get('/late', (socket) => console.log(socket.unref() === socket)),
  back: () => get('/late', (socket) => socket.unref().ref()),
  waiting: () => get('/late', (socket) => setTimeout(() => socket.unref(), 100)),
  body: () => get('/body', undefined, (res) => res.once('data', () => res.socket.unref())),
  agent: () => get('/late', (socket) => socket.unref(), undefined, { keepAlive: true }),
  'half an upload': () => post((req) => req.write('start')),
  'a whole upload': () => post((req) => req.end(Buffer.alloc(3e6, 'a'))),
  'an upload read late': () => post((req) => req.write(Buffer.alloc(5e6, 'a')), '/slow'),
  next: () => inTurn('/never'),
  'next ref': () => inTurn('/late', (socket) => socket.ref()),
};

function get(path, onSocket, onResponse, options) {
  const agent = options && new http.Agent(options);
  const req = http.get({ port: process.argv[3], path, agent }, (res) => {
    console.log(res.statusCode);
    onResponse?.(res);
    res.on('data', (chunk) => console.log(String(chunk)));
    res.on('end', () => console.log('end'));
  });
  if (onSocket) req.on('socket', onSocket);
}

function post(send, path = '/upload') {
  const req = http.request({ port: process.argv[3], method: 'POST', path });
  req.on('socket', (socket) => socket.unref());
  send(req);
}

/** The second request waits for the first one's socket. */
function inTurn(path, onSocket) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const port = process.argv[3];
  http.get({ port, agent, path: '/now' }, (res) => {
    res.socket.unref();
    res.resume();
  });
  const req = http.get({ port, agent, path }, (res) => {
    console.log('second');
    res.resume();
  });
  if (onSocket) req.on('socket', onSocket);
}

if (process.argv[2]) {
  HOW[process.argv[2]]();
  process.on('exit', () => console.log('exit'));
} else {
  let got = [];
  const server = http.createServer((req, res) => {
    let bytes = 0;
    const read = () =>
      req.on('data', (chunk) => {
        bytes += chunk.length;
      });
    if (req.url === '/slow') {
      res.write('early');
      setTimeout(read, 400);
    } else read();
    req.on('close', () => got.push(`${req.url} ${bytes}`));
    if (req.url === '/now') res.end();
    if (req.url === '/body') res.write('early');
    if (req.url === '/body' || req.url === '/late') setTimeout(() => res.end('answer'), 1000);
  });
  server.listen(0, async () => {
    for (const how of Object.keys(HOW)) {
      got = [];
      const child = fork(__filename, [how, server.address().port], { silent: true });
      let out = '';
      for (const stream of [child.stdout, child.stderr])
        stream.on('data', (chunk) => {
          out += chunk;
        });
      const late = setTimeout(() => {
        out += 'does not end';
        child.kill();
      }, 5000);
      const code = await new Promise((resolve) => child.on('close', resolve));
      clearTimeout(late);
      await new Promise((resolve) => setTimeout(resolve, 300));
      console.log(`${how}: ${code} ${out.trim().split('\n').join(' ')} | ${got.join(', ')}`);
    }
    server.closeAllConnections();
    server.close();
  });
}
