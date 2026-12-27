// Who has a port while its owner computes, closes or is killed, and what a client told of it at once
// hears. Runs in live Node and in rifty: their output is one.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const [role, own] = process.argv.slice(2);
const compute = (ms) => {
  for (const end = Date.now() + ms; Date.now() < end; );
};
const listenOn = (port) =>
  new Promise((resolve) => {
    const server = http.createServer().on('error', (err) => resolve(err.code));
    server.listen(port, () => server.close(() => resolve('listening')));
  });

if (role === 'server') {
  const port = Number(own);
  let server;
  const listen = (then) => {
    server = http
      .createServer((req, res) => res.end('the child'))
      .on('listening', () => process.send('listening'))
      .on('error', (err) => process.send(err.code))
      .listen(port, then);
  };
  process.on('message', async (message) => {
    if (message === 'listen') listen();
    if (message === 'listen and tell') {
      listen();
      process.send('told');
    }
    if (message === 'listen, tell and compute') {
      listen();
      process.send('told');
      compute(800);
    }
    if (message === 'listen, compute in the callback') listen(() => compute(1200));
    if (message === 'compute' || message === 'compute long') {
      process.send('computing');
      compute(message === 'compute' ? 1200 : 6000);
    }
    if (message === 'close') server.close(() => process.send('closed'));
    if (message === 'close and compute') {
      server.close();
      process.send('closed');
      compute(1000);
    }
    if (message === 'close and listen') server.close().listen(port);
    if (message === 'try') process.send(await listenOn(port));
  });
  process.send('up');
} else {
  const port = Number(role);
  const self = fileURLToPath(import.meta.url);
  const said = async (child) => (await once(child, 'message'))[0];
  const start = async (on = port) => {
    const child = fork(self, ['server', String(on)]);
    await said(child);
    return child;
  };
  const tell = (child, message) => {
    const answer = said(child);
    child.send(message);
    return answer;
  };
  const answers = () =>
    new Promise((resolve) => {
      http
        .get({ port, agent: false }, (res) => res.on('data', (data) => resolve(String(data))))
        .on('error', (err) => resolve(err.code));
    });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const a = await start();
  const b = await start();

  await tell(a, 'listen');
  const asked = Date.now();
  console.log('beside an idle one:', await listenOn(port));
  console.log('told so within a second:', Date.now() - asked < 1000 ? 'yes' : 'no');
  await tell(a, 'compute');
  console.log('beside one that computes:', await listenOn(port));
  console.log('that one closes:', await tell(a, 'close'));
  console.log('after it closed:', await listenOn(port));

  a.send('listen, compute in the callback');
  await pause(400);
  console.log('beside one that computes in its callback:', await listenOn(port));
  await said(a);
  await tell(a, 'close');

  const mine = http.createServer().listen(port);
  await once(mine, 'listening');
  const tried = tell(b, 'try');
  compute(800);
  console.log('a child beside its parent, which computes:', await tried);
  mine.close();
  await once(mine, 'close');

  const free = listenOn(port);
  compute(3000);
  console.log('a free one, by one that computes as it listens:', await free);

  const heard = new Set();
  let asking = true;
  const clients = Array.from({ length: 4 }, async () => {
    while (asking) await answers();
  });
  for (let i = 0; i < 15; i++) {
    heard.add(await tell(a, 'listen'));
    await tell(a, 'close');
    heard.add(await listenOn(port));
  }
  asking = false;
  await Promise.all(clients);
  console.log('closed and told, clients asking all the time:', ...heard);

  await tell(a, 'listen');
  console.log('closes and listens in one turn:', await tell(a, 'close and listen'));
  await tell(a, 'close and compute');
  console.log('closed and computes, another:', await listenOn(port));

  for (const message of ['listen and tell', 'listen, tell and compute']) {
    const got = new Set();
    for (let i = 0; i < 4; i++) {
      await tell(a, message);
      const up = said(a);
      got.add(await answers());
      await up;
      await tell(a, 'close');
    }
    console.log(`a client told as it does "${message}":`, ...got);
  }

  const both = new Set();
  for (let i = 0; i < 10; i++) {
    const outcomes = await Promise.all([tell(a, 'listen'), tell(b, 'listen')]);
    both.add([...outcomes].sort().join(' and '));
    await tell(outcomes[0] === 'listening' ? a : b, 'close');
  }
  console.log('two at once:', ...both);

  for (const [i, end] of ['SIGTERM', 'SIGKILL', 'SIGKILL while it computes'].entries()) {
    const child = await start(port + 1 + i);
    await tell(child, 'listen');
    if (i === 2) await tell(child, 'compute long');
    const gone = once(child, 'exit');
    child.kill(end.split(' ')[0]);
    await gone;
    console.log(`after ${end}:`, await listenOn(port + 1 + i));
  }
  const gone = [a, b].map((child) => once(child, 'exit'));
  a.kill();
  b.kill();
  await Promise.all(gone);
}
