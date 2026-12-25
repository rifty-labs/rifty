import http from 'node:http';

const listen = (port) =>
  new Promise((resolve) => {
    const server = http.createServer((_req, res) => setTimeout(() => res.end('late'), 50).unref());
    server.listen(port, () => resolve(server));
  });
process.on('exit', () => console.log('exit'));
const held = (await listen(4394)).unref().ref();
const idle = (await listen(4395)).unref();
// Only the open connection, and then the referenced server, keep the process.
http.get({ port: 4395, agent: false }, (res) => {
  res.resume().on('end', () => {
    console.log(`answered ${idle.listening}`);
    setTimeout(() => held.close(() => console.log('closed')), 50).unref();
  });
});
