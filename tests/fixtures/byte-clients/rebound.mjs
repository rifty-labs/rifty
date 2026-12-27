import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import net from 'node:net';

// A connection to a process that is gone; another one has its port by the first request.
const [, file, given, name] = process.argv;
if (name) {
  createServer((_req, res) => res.end(name)).listen(Number(given), function () {
    process.send(this.address().port);
  });
} else {
  const serve = async (port, name) => {
    const child = fork(file, [port, name]);
    return [child, (await once(child, 'message'))[0]];
  };
  const [first, port] = await serve(0, 'the first');
  const socket = net.connect(port, 'localhost').on('error', () => {});
  const closed = new Promise((resolve) => socket.on('close', resolve));
  await once(socket, 'connect');
  first.kill();
  await once(first, 'exit');
  const [second] = await serve(port, 'the second');
  let text = '';
  socket.setEncoding('latin1').on('data', (data) => {
    text += data;
  });
  socket.write('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  await closed;
  console.log(text || 'no answer');
  second.kill();
}
