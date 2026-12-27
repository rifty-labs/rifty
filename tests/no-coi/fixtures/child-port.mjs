// A program whose port is opened by a process of its own: `node child-port.mjs <port> <how>`.
import { fork } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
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
  serve: (name = 'first', host = undefined) =>
    http
      .createServer(({ url }, res) => {
        res.end(name);
        if (url === '/again') process.exit(77);
        if (url === '/end') process.exit(5);
      })
      .listen({ port, host }),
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
  // `vite`: each wildcard address first, its own server a second later.
  vite: async () => {
    for (const host of ['0.0.0.0', '::', '0000:0000:0000:0000:0000:0000:0000:0000'])
      await new Promise((found) => {
        const server = net.createServer();
        server.listen(port, host, () => server.close(found));
      });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    ways.serve('first', 'localhost');
  },
  nothing: () => void search(),
};
ways[how](...rest);
