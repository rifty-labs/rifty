// `own`: the servers are of this process; `other`: of a child.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createClient } from 'graphql-ws';
import { io } from 'socket.io-client';
import WebSocket from 'ws';

let ports;
let child;
if (process.argv[2] === 'own') ports = await (await import('./server.mjs')).start();
else {
  child = fork('server.mjs', ['child']);
  [ports] = await once(child, 'message');
}
const [port, page] = ports;
const at = (path) => `ws://localhost:${port}${path}`;
const say = (name, ...rest) =>
  console.log(
    name,
    ...rest.map((value) => (typeof value === 'string' ? value : JSON.stringify(value))),
  );

const headers = { Authorization: 'Bearer t', Cookie: 'c=1; d=2', 'X-Test': ['one', 'two'] };
const socket = new WebSocket(at('/chat'), { headers, origin: 'https://app.test' });
socket.on('upgrade', (res) => say('ws cookies', res.headers['set-cookie'], res.statusMessage));
say('ws headers', String((await once(socket, 'message'))[0]));
// Long enough for `perMessageDeflate` to act.
socket.send('x'.repeat(5000));
say('ws sent', String((await once(socket, 'message'))[0]), `extensions "${socket.extensions}"`);
socket.close();
await once(socket, 'close');

const refused = async (name, url, options) => {
  const [error] = await once(new WebSocket(url, options), 'error');
  const [, res] = await once(new WebSocket(url, options), 'unexpected-response');
  let body = '';
  for await (const chunk of res) body += chunk;
  const { 'www-authenticate': scheme, 'x-why': why } = res.headers;
  say(name, error.message, res.statusCode, res.statusMessage, body, { scheme, why });
};
await refused('401 with a body', at('/body'));
await refused('401 without one', at('/bare'));
await refused('verifyClient', at('/guarded'));
await refused('no WebSocket there', `ws://localhost:${page}/`);
const big = { headers: { 'X-Big': 'a'.repeat(20_000) } };
await refused('20 KB of headers', at('/chat'), big);
const guest = new WebSocket(at('/guarded'), { headers });
await once(guest, 'open');
say('verifyClient', 'let in');
guest.terminate();

for (const transports of [['websocket'], ['polling', 'websocket']]) {
  const extraHeaders = { authorization: 'Bearer io', 'x-room': 'lobby' };
  const options = { transports, extraHeaders, forceNew: true, reconnection: false };
  const client = io(`http://localhost:${port}`, options);
  const [you] = await new Promise((resolve) => client.on('you', (...args) => resolve(args)));
  const { engine } = client.io;
  if (engine.transport.name !== 'websocket')
    await new Promise((resolve) => engine.once('upgrade', resolve));
  say('socket.io', transports, engine.transport.name, you);
  client.close();
}
const out = io(`http://localhost:${port}`, {
  transports: ['websocket'],
  extraHeaders: { 'x-room': 'closed' },
  forceNew: true,
  reconnection: false,
});
const [failure] = await new Promise((resolve) =>
  out.on('connect_error', (...args) => resolve(args)),
);
say('socket.io refused', failure.message, failure.description?.message);

const client = createClient({
  url: at('/graphql'),
  webSocketImpl: class extends WebSocket {
    constructor(url, protocols) {
      super(url, protocols, { headers: { 'x-user': 'ann' } });
      this.on('upgrade', (res) => say('graphql-ws', res.headers['sec-websocket-protocol']));
    }
  },
});
for (const query of ['{ who }', 'subscription { count }'])
  for await (const { data } of client.iterate({ query })) say('graphql-ws', data);
await client.dispose();
child?.kill();
process.exit();
