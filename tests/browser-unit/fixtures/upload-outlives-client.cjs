// A server that has answered reads an upload on, past the end of its client's process: it left by itself, or was killed.
const http = require('node:http');
const { fork } = require('node:child_process');
const [role, port, path] = process.argv.slice(2);
const SIZE = 20000000;
if (role === 'server') {
  const server = http.createServer((req, res) => {
    const path = req.url;
    let read = 0;
    let stop = path === '/left' ? SIZE - 1e6 : 0;
    req.on('data', (chunk) => {
      read += chunk.length;
      if (!res.writableEnded) res.end('limit');
      if (read < stop) return;
      stop = Number.POSITIVE_INFINITY;
      req.pause();
    });
    const events = [];
    for (const event of ['aborted', 'end', 'close']) req.on(event, () => events.push(event));
    process.on('message', (word) => {
      if (word !== path) return;
      // The client's process is gone. What it sent: all, or about what the kernel holds.
      setTimeout(() => req.resume(), 500);
      const sent = () => (read === SIZE ? 'all' : read > 2e6 ? 'over 2 MB' : read);
      setTimeout(() => process.send([path, 'read', sent(), ...events].join(' ')), 1000);
    });
  });
  process.on('message', (word) => {
    if (word !== 'stop') return;
    server.close();
    process.disconnect();
  });
  server.listen(0, () => process.send({ port: server.address().port }));
} else if (role === 'client') {
  const req = http.request({ port, path, method: 'POST' }, (res) => {
    res.resume().on('end', () => {
      if (path === '/killed') process.kill(process.pid, 'SIGKILL');
    });
  });
  req.on('error', () => {});
  req.end(Buffer.alloc(SIZE));
} else {
  const server = fork(__filename, ['server']);
  let told;
  server.on('message', async (said) => {
    if (typeof said === 'string') {
      console.log(said);
      told();
      return;
    }
    for (const path of ['/left', '/killed']) {
      const [code, signal] = await new Promise((resolve) => {
        fork(__filename, ['client', String(said.port), path]).on('exit', (...how) => resolve(how));
      });
      console.log(path, code, signal);
      server.send(path);
      await new Promise((resolve) => {
        told = resolve;
      });
    }
    server.send('stop');
  });
}
