// The usual graceful shutdown, `SIGTERM` → `server.close(() => process.exit(0))`: a reply to another
// process still being prepared gets out first. A message stands for the signal.
import { fork } from 'node:child_process';
import http from 'node:http';

if (process.argv[2] === 'server') {
  const server = http.createServer((_req, res) => {
    process.send('asked');
    setTimeout(() => res.end('hello'), 600);
  });
  process.on('message', () => {
    console.log('closing');
    server.close(() => {
      console.log('closed');
      process.exit(0);
    });
  });
  server.listen(0, () => process.send(server.address().port));
} else {
  const child = fork(process.argv[1], ['server']);
  const exited = new Promise((resolve) => child.on('exit', resolve));
  const answer = new Promise((resolve) => {
    child.on('message', (message) => {
      if (message === 'asked') return child.send('stop');
      http
        .get({ port: message, host: '127.0.0.1' }, (res) => {
          let body = '';
          res.on('data', (chunk) => {
            body += chunk;
          });
          res.on('end', () => resolve(`${res.statusCode} ${body}`));
        })
        .on('error', (error) => resolve(error.code));
    });
  });
  console.log('answer', await answer);
  console.log('exit', await exited);
}
