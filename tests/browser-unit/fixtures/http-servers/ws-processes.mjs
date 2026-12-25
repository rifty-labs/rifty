// A `ws` server and its clients in different processes, either of which can be killed.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';

const port = 4395;
const url = `ws://localhost:${port}/chat?room=1`;
const role = process.argv[2];

if (role === 'server') {
  const http = createServer((req, res) => res.end('page'));
  const sockets = new WebSocketServer({ server: http, path: '/chat' });
  sockets.on('connection', (socket, req) => {
    if (req.url.endsWith('quit')) process.exit();
    socket.send(`welcome ${req.url}`);
    socket.on('message', (data, binary) => socket.send(binary ? data : `echo ${data}`));
    socket.on('close', (code, reason) => process.send(`server saw ${code} ${reason}`));
  });
  http.listen(port, () => process.send('up'));
  process.on('message', () => {
    process.send('busy');
    // Synchronous work, longer than a client asks who is there.
    setTimeout(() => {
      const end = Date.now() + 1500;
      while (Date.now() < end);
    }, 50);
  });
} else if (role === 'client') {
  // Nothing but the connection keeps this process.
  new WebSocket(url).on('message', () => process.send('joined'));
} else {
  const start = async (name, first) => {
    const child = fork(fileURLToPath(import.meta.url), [name]);
    const [message] = await once(child, 'message');
    if (message !== first) throw new Error(`${name}: ${message}`);
    return child;
  };
  const failed = (socket) => once(socket, 'error').then(([err]) => err.code);
  console.log('no server', await failed(new WebSocket(url)));

  let server = await start('server', 'up');
  const socket = new WebSocket(url);
  console.log(String((await once(socket, 'message'))[0]));
  socket.send('hey');
  console.log(String((await once(socket, 'message'))[0]));
  socket.send(Buffer.from([1, 2]));
  const [bytes, binary] = await once(socket, 'message');
  console.log(`binary ${binary} ${bytes.toString('hex')}`);
  socket.ping('p');
  console.log('pong', String((await once(socket, 'pong'))[0]));
  const seen = once(server, 'message');
  socket.close(4001, 'bye');
  const [code, reason] = await once(socket, 'close');
  console.log(`client saw ${code} ${reason} / ${(await seen)[0]}`);

  const client = await start('client', 'joined');
  const left = once(server, 'message');
  client.kill('SIGKILL');
  console.log('client killed:', (await left)[0]);

  const open = new WebSocket(url);
  await once(open, 'message');
  server.kill('SIGKILL');
  console.log(`server killed: client saw ${(await once(open, 'close'))[0]}`);

  server = await start('server', 'up');
  const again = new WebSocket(url);
  console.log('restarted', String((await once(again, 'message'))[0]));
  again.close();
  await once(again, 'close');

  server.send('work');
  await once(server, 'message');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const patient = new WebSocket(url);
  console.log('busy server:', String((await once(patient, 'message'))[0]));
  patient.terminate();

  const brief = new WebSocket(`${url}&quit`);
  console.log(`server quit at the connection: client saw ${(await once(brief, 'close'))[0]}`);
}
