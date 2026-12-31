// A program whose ports come and go, asked over HTTP: its own, a process's, one of the net's choice.
import { fork } from 'node:child_process';
import { writeFile } from 'node:fs';
import http from 'node:http';

const [port, child] = process.argv.slice(2);
const serve = (at, answer) =>
  new Promise((resolve) => {
    const server = http.createServer(answer);
    server.listen(Number(at), () => resolve(server));
  });
let helper;
let free;
const does = {
  async fork() {
    helper = fork(process.argv[1], [String(Number(port) + 1), 'child']);
    await new Promise((resolve) => helper.once('message', resolve));
  },
  async kill() {
    helper.kill('SIGKILL');
    await new Promise((resolve) => helper.once('exit', resolve));
  },
  async free() {
    free = await serve(0, (_, res) => res.end('free'));
    return String(free.address().port);
  },
  async shut() {
    await new Promise((resolve) => free.close(resolve));
  },
  /** Writes without a pause: each write's callback asks the next (ADR-0697: its death waits). */
  write() {
    (function next() {
      writeFile('/app/n.txt', 'n', next);
    })();
    return 'writing';
  },
  /** As a search for a free port does: nobody is told of it. */
  async probe() {
    await new Promise((resolve) => {
      const server = http.createServer();
      server.listen(Number(port) + 2, () => server.close(resolve));
    });
  },
};
const main = await serve(port, async (req, res) => {
  const what = req.url.slice(1);
  if (what === 'end') return res.end('end', () => process.exit(0));
  if (what === 'crash')
    return res.end('crash', () =>
      setTimeout(() => {
        throw new Error('crash');
      }),
    );
  if (what === 'again' || what === 'later') {
    res.end('again');
    const pause = what === 'again' ? 50 : 60_000;
    main.close(() => setTimeout(() => main.listen(Number(port)), pause));
    return main.closeAllConnections();
  }
  res.end((await does[what]?.()) ?? (child ? 'child' : 'main'));
});
process.send?.('up');
