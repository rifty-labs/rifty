import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';

/** `role`: how its server leaves a handshake before the 101. */
const [, , role] = process.argv;
const answers = {
  drops: (socket) => socket.destroy(),
  refuses: (socket) => socket.end('HTTP/1.1 403 Forbidden\r\ncontent-length: 2\r\n\r\nno'),
  dies: () => process.exit(),
};
const attempt = (port) => {
  const socket = new WebSocket(`ws://localhost:${port}`);
  socket.onopen = () => console.log('open');
  socket.onerror = ({ error }) => console.log('error', error.name);
  return new Promise((resolve) => {
    socket.onclose = ({ code, wasClean }) => resolve(console.log('close', code, wasClean));
  });
};
const serve = (answer) => {
  const server = createServer().on('upgrade', (_, socket) => answer(socket));
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
};

if (role === 'server') {
  const server = await serve(answers.dies);
  process.send(server.address().port);
} else if (role === 'child') {
  // Nothing ends it but its sockets' own end.
  for (const name of ['drops', 'refuses']) {
    console.log(name);
    const server = await serve(answers[name]);
    await attempt(server.address().port);
    server.close();
  }
} else {
  const [code] = await once(fork('fails.mjs', ['child']), 'exit');
  console.log('child exit', code);
  if (role === 'other') {
    const [port] = await once(fork('fails.mjs', ['server']), 'message');
    console.log('dies');
    await attempt(port);
  }
}
