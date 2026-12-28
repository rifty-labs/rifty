// A dev server that ends itself, as `how` of `/end?how=` says.
import { spawn } from 'node:child_process';
import cluster from 'node:cluster';
import { appendFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';

const port = Number(process.argv[2]);
appendFileSync('starts.txt', 'start ');
let lived = 0;
setInterval(() => lived++, 100).unref();
process.on('exit', (code) => {
  writeFileSync('last.txt', `exit ${code}`);
  console.log(`exit ${code}`);
});
const ends = {
  exit: () => process.exit(3),
  close: () => {
    server.close();
    server.closeAllConnections();
  },
  rejection: () => void Promise.reject(new Error('lost')),
  listener: () => {
    process.on('uncaughtException', () => {
      throw new Error('again');
    });
    throw new Error('first');
  },
  // Nobody is connected but by an idle keep-alive.
  idle: () => server.close(),
  unref: () => server.unref(),
  // What else the program waits for keeps it, and its server with it.
  timer: () => {
    server.unref();
    setTimeout(() => console.log('timer'), 3000);
  },
  child: () => {
    server.unref();
    spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)']).on('exit', (code) =>
      console.log(`child ${code}`),
    );
  },
  // Its server closed, only a port's listener waits: the timer that sends holds nothing.
  message: () => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      server.listen(port, () => console.log('up again'));
    };
    setTimeout(() => port2.postMessage(1), 1000).unref();
    ends.close();
  },
  // Not in Node: rifty has no cluster.
  gap: () => cluster.fork(),
  busy: () => http.createServer().listen(port),
};
const server = http.createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');
  if (pathname === '/open') res.write('part');
  else if (pathname === '/last') res.end('l'.repeat(100_000), () => process.exit(0));
  // Both write more than anybody has read by the exit.
  else if (pathname === '/half') {
    res.write(Buffer.alloc(1_000_000, 'h'));
    setTimeout(() => process.exit(3), 300);
  } else if (pathname === '/flood') {
    const more = () => {
      while (res.write(Buffer.alloc(65_536, 'f')));
      // A turn between: Node's 'drain' comes on nextTick, and a fast reader keeps the timer out for ever.
      res.once('drain', () => setImmediate(more));
    };
    more();
    setTimeout(() => process.exit(3), 300);
  } else if (pathname === '/bye') {
    lived = 0;
    res.end('bye', () => setTimeout(ends[searchParams.get('how')], 50));
  } else if (pathname === '/lived') res.end(String(lived));
  else if (pathname === '/end') setTimeout(ends[searchParams.get('how')], 50);
  else if (pathname === '/') res.end('up');
});
server.keepAliveTimeout = 200;
server.listen(port, () => console.log('up'));
