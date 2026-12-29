import tls from 'node:tls';

const socket = tls.connect({
  port: +process.argv[2],
  servername: 'agent1',
  rejectUnauthorized: false,
});
setInterval(() => socket.write('more'), 5);
