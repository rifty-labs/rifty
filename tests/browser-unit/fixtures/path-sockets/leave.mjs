// `exit`: ends with a server and a connection open. `stay`: listens until its process is gone.
// `after`: what the next process finds at the path.
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';

const at = './leave.sock';
const failure = (emitter) => new Promise((ok) => emitter.on('error', (e) => ok(e.code)));
const [, , role] = process.argv;
if (role === 'after') {
  console.log('after', fs.statSync(at).isSocket(), await failure(net.connect(at)));
  console.log('listen', await failure(net.createServer().listen(at)));
  fs.rmSync(at);
  const server = net.createServer().listen(at);
  await once(server, 'listening');
  console.log('listens');
  server.close();
} else {
  const server = net.createServer(() => {}).listen(at);
  server.on('close', () => console.log('never'));
  net.connect(at).on('connect', () => {
    if (role === 'stay') return fs.writeFileSync('./up', 'up');
    console.log('leaves', fs.existsSync(at));
    process.exit();
  });
}
