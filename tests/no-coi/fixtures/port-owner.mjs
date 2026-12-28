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

/** `run` under a clock of a test's own, as sinon and jest set one: its timers run as `tick` moves it. */
const withFakeClock = async (run) => {
  const { setTimeout, setInterval, clearTimeout, clearInterval } = globalThis;
  const timers = new Set();
  let now = 0;
  const set =
    (again) =>
    (fn, ms = 0, ...args) => {
      const timer = { at: now + Math.max(1, ms), ms: again && Math.max(1, ms), fn, args };
      timer.ref = () => timer;
      timer.unref = timer.ref;
      timers.add(timer);
      return timer;
    };
  const clear = (timer) => timers.delete(timer);
  const tick = (ms) => {
    for (const end = now + ms; ; ) {
      const [next] = [...timers].filter(({ at }) => at <= end).sort((x, y) => x.at - y.at);
      now = next?.at ?? end;
      if (!next) return;
      if (next.ms) next.at += next.ms;
      else timers.delete(next);
      next.fn(...next.args);
    }
  };
  const fakes = { setTimeout: set(false), setInterval: set(true) };
  Object.assign(globalThis, fakes, { clearTimeout: clear, clearInterval: clear });
  try {
    await run(tick, (ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  } finally {
    Object.assign(globalThis, { setTimeout, setInterval, clearTimeout, clearInterval });
  }
};

if (role === 'server') {
  const port = Number(own);
  let server;
  let posts = 0;
  const listen = (then, forOne = false) => {
    server = http
      .createServer((req, res) => {
        if (req.method === 'POST') posts++;
        res.end('the child');
        if (forOne) server.close();
      })
      .on('listening', () => process.send('listening'))
      .on('error', (err) => process.send(err.code))
      .listen(port, then);
  };
  process.on('message', async (message) => {
    if (message === 'listen') listen();
    if (message === 'listen for one request') listen(undefined, true);
    if (message === 'posts') {
      process.send(posts);
      posts = 0;
    }
    if (message === 'compute and close') {
      process.send('computing');
      compute(1000);
      server.close();
    }
    if (message === 'listen until it has it') {
      server = http
        .createServer((req, res) => {
          posts++;
          res.end('the child');
        })
        .on('listening', () => process.send('listening'))
        .on('error', () => setTimeout(() => server.listen(port), 50))
        .listen(port);
    }
    if (message === 'listen and tell') {
      listen();
      process.send('told');
    }
    if (message === 'listen, tell and compute') {
      listen();
      process.send('told');
      compute(800);
    }
    if (message === 'listen, tell and compute briefly') {
      listen();
      process.send('told');
      compute(120);
    }
    if (message === 'compute briefly') {
      process.send('computing');
      compute(60);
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
    if (message === 'try and tell') process.send('told');
    if (message.startsWith('try')) process.send(await listenOn(port));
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
  const answers = (method = 'GET') =>
    new Promise((resolve) => {
      http
        .request({ port, method, agent: false }, (res) =>
          res.on('data', (data) => resolve(String(data))),
        )
        .on('error', (err) => resolve(err.code))
        .end();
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

  for (const message of ['listen and tell', 'listen, tell and compute briefly']) {
    const got = new Set();
    for (let i = 0; i < 10; i++) {
      await tell(a, 'listen for one request');
      await tell(a, 'compute briefly');
      await tell(b, message);
      const outcome = said(b);
      const answer = await answers('POST');
      got.add(`${answer}, the other ${await outcome}`);
      if ((await outcome) === 'listening') await tell(b, 'close');
    }
    const posts = [await tell(a, 'posts'), await tell(b, 'posts')];
    console.log(`the owner answers one and closes, another does "${message}":`, ...got);
    console.log('each request run once:', posts.join(' and '));
  }

  await tell(a, 'listen');
  await tell(a, 'compute and close');
  const had = tell(b, 'listen until it has it');
  await pause(50);
  const given = http.request({ port, method: 'POST', agent: false });
  const failed = once(given, 'error');
  given.end();
  await pause(250);
  given.destroy(new Error('given up'));
  console.log('a client beside one that computes:', (await failed)[0].message);
  console.log('that one closes, another one:', await had);
  await pause(400);
  const run = [await tell(a, 'posts'), await tell(b, 'posts')];
  console.log('the request given up is run:', run.join(' and '));
  await tell(b, 'close');

  const first = http.createServer().listen(port);
  const second = http.createServer();
  const refused = [];
  await new Promise((resolve) => {
    second.on('error', (err) => {
      if (refused.push(err.code) === 1) second.listen(port);
      else resolve();
    });
    second.listen(port);
  });
  second.close();
  console.log('two servers of one process, the second twice:', ...refused);
  console.log('then another process:', await tell(b, 'try'));
  first.close();
  await once(first, 'close');

  for (const ms of [60_000, 0]) {
    await withFakeClock(async (tick, realPause) => {
      const outcome = [];
      const server = http.createServer();
      server.on('listening', () => outcome.push('listening'));
      server.on('error', (err) => outcome.push(err.code));
      server.listen(port);
      tick(ms);
      await realPause(300);
      console.log(`a fake clock moved ${ms} ms in the turn of listen:`, ...outcome);
      server.close();
    });
  }
  await withFakeClock(async (_, realPause) => {
    await tell(a, 'listen, tell and compute briefly');
    const up = said(a);
    const nothing = realPause(3000).then(() => 'nothing');
    const text = fetch(`http://127.0.0.1:${port}`).then((res) => res.text());
    console.log('fetch under a fake clock:', await Promise.race([text, nothing]));
    await up;
  });
  await tell(a, 'close');

  const both = new Set();
  for (let i = 0; i < 10; i++) {
    const outcomes = await Promise.all([tell(a, 'listen'), tell(b, 'listen')]);
    both.add([...outcomes].sort().join(' and '));
    await tell(outcomes[0] === 'listening' ? a : b, 'close');
  }
  console.log('two at once:', ...both);

  const ends = [
    'SIGTERM',
    'SIGKILL',
    'SIGKILL while it computes',
    'SIGKILL while it computes, as its killer does then',
  ];
  for (const [i, end] of ends.entries()) {
    const child = await start(port + 1 + i);
    const next = await start(port + 1 + i);
    await tell(child, 'listen');
    if (i >= 2) await tell(child, 'compute long');
    const gone = once(child, 'exit');
    child.kill(end.split(' ')[0]);
    await gone;
    await tell(next, 'try and tell');
    const tried = said(next);
    if (i === 3) compute(3000);
    console.log(`after ${end}:`, await tried);
    next.kill();
    await once(next, 'exit');
  }
  const gone = [a, b].map((child) => once(child, 'exit'));
  a.kill();
  b.kill();
  await Promise.all(gone);
}
