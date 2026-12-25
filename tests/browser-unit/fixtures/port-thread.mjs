// A server in a thread: its clients, who may listen beside it, and when its port is free again.
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const self = fileURLToPath(import.meta.url);
const [port, held] = (process.env.PORTS ?? '4395,4394').split(',').map(Number);
const ask = (who) =>
  new Promise((resolve) => {
    http
      .get({ port, agent: false }, (res) => res.on('data', (data) => resolve(`${who}: ${data}`)))
      .on('error', (err) => resolve(`${who}: ${err.code}`));
  }).then((said) => console.log(said));

const listenHere = (on) =>
  new Promise((resolve) => {
    const server = http.createServer().on('error', (err) => resolve(err.code));
    server.listen(on, () => server.close(() => resolve('listening')));
  });
/** A thread, or one inside it, that listens and then does `act`. */
const holder = async (data) => {
  const thread = new Worker(self, { workerData: data });
  await once(thread, 'message');
  return thread;
};

if (workerData?.nested) {
  const thread = await holder({ ...workerData, nested: false });
  thread.on('error', () => {});
  parentPort.on('message', () => {});
  parentPort.postMessage('up');
} else if (workerData) {
  parentPort.on('message', () => {});
  http.createServer().listen(workerData.on, () => {
    parentPort.postMessage('up');
    if (workerData.act === 'wait')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, workerData.ms);
    else for (const end = Date.now() + workerData.ms; Date.now() < end; );
    if (workerData.exits) process.exit();
  });
} else if (!isMainThread) {
  parentPort.on('message', () => {});
  const server = http.createServer((req, res) => {
    req.resume().on('end', () => res.end('the thread'));
  });
  server.on('error', (err) => parentPort.postMessage(err.code));
  server.listen(port, () => parentPort.postMessage('listening'));
} else if (process.argv[2] === 'client') {
  await ask('another process');
} else if (process.argv[2] === 'listen later') {
  process.once('message', () => setTimeout(async () => process.send(await listenHere(held)), 1200));
  process.send('up');
} else if (process.argv[2] === 'with a thread') {
  await holder({ on: held, act: 'compute', ms: 20_000 });
  process.send('up');
} else {
  const thread = new Worker(self);
  console.log((await once(thread, 'message'))[0]);
  await ask('its main thread');
  spawnSync(process.execPath, [self, 'client'], { stdio: 'inherit' });
  const second = new Worker(self);
  console.log('a second thread:', (await once(second, 'message'))[0]);
  await Promise.all([thread.terminate(), second.terminate()]);
  await ask('after its end');

  const first = new Worker(self);
  await once(first, 'message');
  const upload = http.request({ port, method: 'POST', agent: false });
  const said = new Promise((resolve) => {
    upload.on('response', () => resolve('answered')).on('error', (err) => resolve(err.code));
  });
  upload.write('a');
  await new Promise((resolve) => setTimeout(resolve, 500));
  await first.terminate();
  const next = new Worker(self);
  await once(next, 'message');
  upload.end('b');
  console.log('an upload whose server was replaced:', await said);
  await next.terminate();

  for (const nested of [false, true])
    for (const [act, ms] of [
      ['idle', 0],
      ['compute', 50],
      ['compute', 1000],
      ['wait', 1000],
    ]) {
      const owner = await holder({ on: held, act, ms, nested });
      const beside = await listenHere(held);
      await owner.terminate();
      console.log(
        nested ? 'nested' : 'thread',
        act,
        ms,
        beside,
        'after it:',
        await listenHere(held),
      );
    }

  const child = fork(self, ['with a thread'], { stdio: ['ignore', 'inherit', 'ignore', 'ipc'] });
  await once(child, 'message');
  const gone = once(child, 'exit');
  child.kill('SIGKILL');
  await gone;
  console.log('its process killed while it computes:', await listenHere(held));

  const other = fork(self, ['listen later'], { stdio: ['ignore', 'inherit', 'ignore', 'ipc'] });
  await once(other, 'message');
  await holder({ on: held, act: 'compute', ms: 300, exits: true });
  other.send('go');
  const later = once(other, 'message');
  for (const end = Date.now() + 3000; Date.now() < end; );
  console.log('of a thread that ended while its process computes:', (await later)[0]);
}
