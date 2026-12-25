// One port, several processes: who may listen on it, and when it is free again.
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const [role, name, own] = process.argv.slice(2);
const ports = (process.env.PORTS ?? '4396,4397,4398').split(',').map(Number);
const port = Number(own ?? ports[0]);
const listenHere = (on = port) =>
  new Promise((resolve) => {
    const server = http.createServer();
    server.on('error', (err) => resolve(err.code));
    server.listen(on, () => server.close(() => resolve('listening')));
  });

const manyPorts = async () => {
  const servers = Array.from({ length: 400 }, () => http.createServer().listen(0));
  await Promise.all(servers.map((server) => once(server, 'listening')));
  const ports = servers.map((server) => server.address().port);
  for (const server of servers) server.unref();
  return ports;
};

if (role === 'server') {
  const server = http.createServer((req, res) => res.end(name));
  server.on('listening', () => process.send('listening'));
  server.on('error', (err) => process.send(err.code));
  let other;
  const compute = (ms) => {
    for (const end = Date.now() + ms; Date.now() < end; );
  };
  process.on('message', (message) => {
    if (message === 'listen') server.listen(port);
    if (message === 'close') server.close(() => process.send('closed'));
    if (message === 'close and compute') {
      server.close();
      process.send('closed');
      compute(1500);
    }
    if (message === 'listen and compute') {
      server.listen(port);
      compute(2500);
    }
    if (message === 'listen, tell and compute') {
      server.listen(port);
      process.send('told');
      compute(1000);
    }
    if (message === 'close and listen') server.close().listen(port);
    if (message === 'crash') throw new Error('crash');
    if (message === 'exit') process.exit();
    if (message === 'compute' || message === 'compute long') {
      process.send('computing');
      compute(message === 'compute' ? 1500 : 6000);
    }
    if (message === 'any port') {
      other = http.createServer().listen(0);
      process.send(other.address().port);
    }
    if (message === 'many ports') void manyPorts().then((ports) => process.send(ports));
    if (message === 'close it') other.close(() => process.send('closed'));
    if (typeof message === 'number') {
      other = http.createServer().listen(message, () => process.send('listening'));
      other.on('error', (err) => process.send(err.code));
    }
  });
  server.listen(port);
} else if (role === 'listen first') {
  http
    .createServer()
    .on('error', (err) => process.send(err.code))
    .listen(port, () => process.send('listening'));
  process.send('asked');
  for (const end = Date.now() + 1500; Date.now() < end; );
} else if (role === 'listen once') {
  console.log('its child:', await listenHere());
} else {
  const start = (name) =>
    fork(fileURLToPath(import.meta.url), ['server', name], {
      stdio: ['ignore', 'inherit', 'ignore', 'ipc'],
    });
  // A child that ended says nothing more: the row fails and does not wait.
  const said = async (child) => {
    const other = new AbortController();
    const ended = once(child, 'exit', { signal: other.signal }).then(() => ['ended']);
    ended.catch(() => {});
    const [message] = await Promise.race([once(child, 'message', { signal: other.signal }), ended]);
    other.abort();
    return message;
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
  const closed = http.createServer().listen(port);
  await once(closed, 'listening');
  closed.close();
  const self = fileURLToPath(import.meta.url);
  // Its parent does nothing else until it ends.
  spawnSync(process.execPath, [self, 'listen once'], { stdio: 'inherit' });

  const again = http.createServer();
  const heard = [];
  for (const event of ['listening', 'close']) again.on(event, () => heard.push(event));
  again.listen(port).close().listen(port);
  await new Promise((resolve) => setTimeout(resolve, 100));
  console.log('listens, closes and listens in one turn:', ...heard);
  again.close();

  const killIdle = async (end, on) => {
    const answered = [];
    for (let i = 0; i < 20; i++) {
      const idle = fork(self, ['server', 'idle', on], {
        stdio: ['ignore', 'inherit', 'ignore', 'ipc'],
      });
      await said(idle);
      const gone = once(idle, 'exit');
      idle.kill(end);
      await gone;
      answered.push(await listenHere(on));
    }
    return [`at once after ${end} of an idle server:`, new Set(answered)];
  };
  const ends = [killIdle('SIGTERM', ports[1]), killIdle('SIGKILL', ports[2])];
  for (const said of await Promise.all(ends)) console.log(...said);

  const first = fork(self, ['listen first'], { stdio: ['ignore', 'inherit', 'ignore', 'ipc'] });
  await said(first);
  const outcome = said(first);
  console.log('beside one whose first act was to listen, and computes:', await listenHere());
  console.log('that one:', await outcome);
  const firstGone = once(first, 'exit');
  first.kill();
  await firstGone;

  const killed = start('killed');
  await said(killed);
  await tell(killed, 'compute long');
  killed.kill('SIGKILL');
  console.log('in the turn that killed one that computes:');
  spawnSync(process.execPath, [self, 'listen once'], { stdio: 'inherit' });

  let a = start('a');
  console.log('a', await said(a));
  await tell(a, 'compute');
  const b = start('b');
  console.log('b, while a computes:', await said(b));
  console.log('answers:', await answers());
  console.log('a closes and listens in one turn:', await tell(a, 'close and listen'));

  for (let i = 0; i < 3; i++) {
    await tell(a, 'close');
    console.log('a closed, b', await tell(b, 'listen'));
    await tell(b, 'close');
    console.log('b closed, a', await tell(a, 'listen'));
  }

  await tell(a, 'close and compute');
  console.log('a closed and computes, b', await tell(b, 'listen'));
  await tell(b, 'close');
  console.log('b closed, a', await tell(a, 'listen'));

  for (const end of ['SIGTERM', 'SIGKILL', 'crash', 'exit', 'SIGKILL while it computes']) {
    const gone = once(a, 'exit');
    if (end === 'SIGKILL while it computes') await tell(a, 'compute long');
    if (end === 'crash' || end === 'exit') a.send(end);
    else a.kill(end.split(' ')[0]);
    await gone;
    a = start('a');
    console.log(`a again after ${end}:`, await said(a), await answers());
  }

  console.log('beside a:', await listenHere());
  await tell(a, 'close');
  await tell(b, 'listen');
  await tell(b, 'compute');
  a.kill('SIGKILL'); // It listened on the port once: b has it now.
  await once(a, 'exit');
  console.log('beside b, which computes, after a died:', await listenHere());

  const c = start('c');
  const d = start('d');
  await Promise.all([said(c), said(d)]);
  const gone = once(b, 'exit');
  await tell(b, 'compute long');
  b.kill('SIGKILL');
  await gone;
  // Longer than Chromium keeps the lock of a dead one.
  console.log('c, computing too, after b died computing:', await tell(c, 'listen and compute'));
  await tell(c, 'close');

  await tell(c, 'listen, tell and compute');
  const listening = said(c);
  console.log('asked before c gave its turn back:', await answers(), await listening);
  await tell(c, 'close');

  const any = await tell(c, 'any port');
  console.log('two any ports differ:', any !== (await tell(d, 'any port')));
  console.log('the any port of c, d', await tell(d, any));
  await tell(c, 'close it');
  console.log('c closed it, d', await tell(d, any));
  console.log('the next any port of c is another:', (await tell(c, 'any port')) !== any);
  const [ofC, ofD] = await Promise.all([tell(c, 'many ports'), tell(d, 'many ports')]);
  console.log('ports both drew:', ofC.filter((port) => ofD.includes(port)).length);
  c.kill();
  d.kill();
}
