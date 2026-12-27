// A log line of a request over a kept connection names that request, whoever opened or closed it.
import { AsyncLocalStorage } from 'node:async_hooks';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const at = './context.sock';
if (process.argv[2] === 'server') {
  // Reads each request late, answers its size.
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    let size = 0;
    socket.pause();
    socket.on('data', (d) => {
      size += d.length;
    });
    socket.on('end', () => socket.write(String(size)));
    setTimeout(() => socket.resume(), 50);
  });
  server.listen(at, () => process.send('up'));
  process.on('disconnect', () => server.close());
} else {
  const request = new AsyncLocalStorage();
  const log = (what) => console.log(what, request.getStore());
  const server = fork(fileURLToPath(import.meta.url), ['server']);
  await once(server, 'message');
  const socket = request.run('opens', () => net.connect(at));
  socket.on('close', () => {
    log('closed');
    server.disconnect();
  });
  await once(socket, 'connect');
  request.run('sends', () => {
    socket.write(Buffer.alloc(500_000), () => log('sent'));
    socket.once('drain', () => {
      log('drained');
      socket.end();
    });
  });
  const [size] = await once(socket, 'data');
  console.log(String(size));
  request.run('closes', () => socket.destroy());
}
