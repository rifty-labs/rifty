// `unref()` and `ref()` of a request's socket, to a server of another process.
const http = require('node:http');
const { fork } = require('node:child_process');

const HOW = ['plain', 'ref', 'unref', 'back', 'late', 'body', 'keep-alive', 'keep-alive unref'];
const [, , how, port] = process.argv;
if (how) {
  const agent = how.startsWith('keep-alive') ? new http.Agent({ keepAlive: true }) : undefined;
  const req = http.get({ port, path: `/${how.split(' ')[0]}`, agent }, (res) => {
    console.log(res.statusCode);
    if (how === 'body') res.once('data', () => res.socket.unref());
    res.on('data', (chunk) => console.log(String(chunk)));
    res.on('end', () => console.log('end'));
  });
  req.on('socket', (socket) => {
    if (how === 'ref') console.log(socket.ref() === socket);
    if (how.endsWith('unref')) console.log(socket.unref() === socket);
    if (how === 'back') socket.unref().ref();
    if (how === 'late') setTimeout(() => socket.unref(), 100);
  });
  process.on('exit', () => console.log('exit'));
} else {
  const server = http.createServer((req, res) => {
    if (req.url === '/body') res.write('early');
    setTimeout(() => res.end('answer'), 1500);
  });
  server.listen(0, async () => {
    for (const how of HOW) {
      const child = fork(__filename, [how, server.address().port], { silent: true });
      let out = '';
      for (const stream of [child.stdout, child.stderr])
        stream.on('data', (chunk) => {
          out += chunk;
        });
      const code = await new Promise((resolve) => child.on('close', resolve));
      console.log(`${how}: ${code} ${out.trim().split('\n').join(' ')}`);
    }
    server.closeAllConnections();
    server.close();
  });
}
