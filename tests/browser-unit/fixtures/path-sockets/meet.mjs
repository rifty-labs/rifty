// A server on a fixed path answers its project's name to clients in another process.
import { fork } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const at = './meet.sock';
const [name, role] = process.argv.slice(2);
if (role === 'client') {
  const answers = [];
  for (let i = 0; i < 20; i++) {
    const socket = net.connect(at).setEncoding('utf8');
    answers.push((await socket.toArray()).join(''));
  }
  console.log(answers.length, [...new Set(answers)].join());
} else {
  const server = net.createServer((socket) => socket.end(name));
  server.listen(at, async () => {
    // The other project's server is up by the first client.
    await new Promise((ok) => setTimeout(ok, 300));
    fork(fileURLToPath(import.meta.url), [name, 'client']).on('exit', () => server.close());
  });
}
