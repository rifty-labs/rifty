import { fork } from 'node:child_process';
import { once } from 'node:events';
import { serve } from './server.mjs';

const lines = [];
const waiting = [];
const told = (line) => {
  const next = waiting.shift();
  if (next) next(line);
  else lines.push(line);
};
const heard = async () =>
  console.log('server:', lines.shift() ?? (await new Promise((resolve) => waiting.push(resolve))));

const other = process.argv[2] === 'other';
const child = other ? fork('server.mjs', ['child']) : undefined;
const server = other ? undefined : await serve(told);
const port = other ? (await once(child, 'message'))[0] : server.address().port;
child?.on('message', told);

const open = async (path, protocols) => {
  const socket = new WebSocket(`ws://localhost:${port}${path}`, protocols);
  socket.addEventListener('close', ({ code, reason, wasClean }) =>
    console.log('close', code, reason, wasClean),
  );
  socket.addEventListener('error', ({ error }) => console.log('error', error.name, error.message));
  await Promise.race([once(socket, 'open'), once(socket, 'close')]);
  return socket;
};
const answer = async (socket, data) => {
  socket.send(data);
  return (await once(socket, 'message'))[0].data;
};

const talk = await open('/talk', ['chat', 'v2']);
if (talk.readyState === WebSocket.OPEN) {
  await heard();
  console.log(
    talk.protocol,
    talk instanceof WebSocket,
    talk.constructor === WebSocket,
    String(talk),
  );
  console.log(await answer(talk, 'héllo'));
  const blob = await answer(talk, new Blob(['bl', 'ob']));
  console.log(blob instanceof Blob, await blob.text());
  talk.binaryType = 'arraybuffer';
  console.log(new Uint8Array(await answer(talk, new Uint8Array([1, 2, 3]))));
  console.log((await answer(talk, 'z'.repeat(300_000))).length);
  talk.close(4001, 'bye');
  await once(talk, 'close');
  await heard();

  if (other) {
    const [code] = await once(fork('leaves.mjs', [String(port)]), 'exit');
    console.log('client exit', code);
    await heard();
    await heard();
    const kept = await open('/kept');
    await heard();
    const closed = once(kept, 'close');
    child.send('exit');
    await closed;
  }
}
child?.kill();
server?.close();
