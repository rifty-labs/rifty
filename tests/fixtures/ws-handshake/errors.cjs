const { WebSocket, WebSocketServer } = require('ws');
const fail = (name) => {
  process.nextTick(() => console.log('tick', name));
  queueMicrotask(() => console.log('job', name));
  throw new Error(name);
};
if (process.argv[2] === 'heard')
  process.on('uncaughtException', (e) => console.log('caught', e.message));
process.on('exit', (code) => console.log(`exit ${code}`));
const server = new WebSocketServer({ port: 0 }, () => {
  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  client.on('open', () => client.send('a'));
  client.on('message', () => {
    setTimeout(() => process.exit(), 1);
    fail('client');
  });
});
server.on('connection', (peer) => {
  peer.on('message', () => {
    setTimeout(() => peer.send('b'), 1);
    fail('server');
  });
});
