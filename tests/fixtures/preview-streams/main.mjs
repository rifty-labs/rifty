// The server's process ends when the page asks; the port is served again a second later.
import { fork } from 'node:child_process';

const start = () => {
  const server = fork('server.mjs', process.argv.slice(2));
  server.on('exit', () => setTimeout(start, 1000));
};
start();
