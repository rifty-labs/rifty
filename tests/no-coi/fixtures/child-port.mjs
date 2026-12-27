// A program whose port is opened by a process of its own: `node child-port.mjs <port> <how>`.
import { fork } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const [port, how, ...rest] = process.argv.slice(2);
const start = (...args) =>
  fork(fileURLToPath(import.meta.url), [port, ...args]).on('exit', (code) => {
    // As `next dev` after a change of its config: another process takes the port.
    if (code === 77) setTimeout(start, 200, 'serve', 'second');
    else process.exit(code);
  });
/** Whether the port is free, as `get-port` and its kin ask. */
const search = () =>
  new Promise((found) => {
    const server = http.createServer();
    server.listen(port, () => server.close(found));
  });
const ways = {
  serve: (name = 'first') =>
    http
      .createServer(({ url }, res) => {
        res.end(name);
        if (url === '/again') process.exit(77);
        if (url === '/end') process.exit(5);
      })
      .listen(port),
  fork: () => start('serve'),
  deep: () => start('fork'),
  // `nuxt dev`
  search: async () => {
    await search();
    start('serve');
  },
  // `react-router-serve`
  own: async () => {
    await search();
    ways.serve();
  },
  nothing: () => void search(),
};
ways[how](...rest);
