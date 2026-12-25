// Clients of a server that is just starting, or that is killed: what they hear, and how often it hears them.
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const port = Number((process.env.PORTS ?? '4392').split(',')[0]);
const compute = (ms) => {
  for (const end = Date.now() + ms; Date.now() < end; );
};
const ask = () =>
  new Promise((resolve) => {
    http
      .get({ port, agent: false }, (res) => res.on('data', (data) => resolve(String(data))))
      .on('error', (err) => resolve(err.code));
  });
const untilUp = async () => {
  for (;;) {
    const answer = await ask();
    if (answer !== 'ECONNREFUSED') return answer;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
};
const listenHere = () =>
  new Promise((resolve) => {
    const server = http.createServer().on('error', (err) => resolve(err.code));
    server.listen(port, () => server.close(() => resolve('listening')));
  });

const role = process.argv[2];
if (role !== undefined) {
  let hits = 0;
  http
    .createServer((req, res) => {
      hits++;
      setTimeout(() => res.end(role), 100);
    })
    .listen(port, () => process.send?.('up'));
  process.on('message', (message) => {
    process.send(hits);
    if (message === 'compute') compute(20_000);
  });
  if (role === 'busy') compute(1300);
} else {
  const start = (name) => fork(self, [name], { stdio: ['ignore', 'inherit', 'ignore', 'ipc'] });
  const end = async (child) => {
    const gone = once(child, 'exit');
    child.kill('SIGKILL');
    await gone;
  };
  for (const [name, times] of [
    ['idle', 10],
    ['busy', 3],
  ]) {
    const heard = new Set();
    const hits = new Set();
    for (let i = 0; i < times; i++) {
      const server = start(name);
      const up = once(server, 'message');
      for (const answer of await Promise.all(Array.from({ length: 8 }, untilUp))) heard.add(answer);
      await up;
      server.send('hits');
      hits.add((await once(server, 'message'))[0]);
      await end(server);
    }
    console.log(`eight that ask until one is there (${name}):`, heard, 'it got', hits);
  }

  const server = start('killed');
  await once(server, 'message');
  server.send('compute');
  await once(server, 'message');
  const unanswered = ask();
  await new Promise((resolve) => setTimeout(resolve, 700));
  await end(server);
  console.log('a client of one killed before it took the connection:', await unanswered);

  spawnSync(process.execPath, [self, 'hold'], { timeout: 1500 });
  console.log('after one that spawnSync ended at its timeout:', await listenHere());
}
