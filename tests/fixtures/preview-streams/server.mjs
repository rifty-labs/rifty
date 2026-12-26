import { readFileSync } from 'node:fs';
import http from 'node:http';

const signals = new Map();
/** Something one request waits for and another one tells. */
const signal = (name) => {
  if (!signals.has(name)) signals.set(name, Promise.withResolvers());
  return signals.get(name);
};

/** What the server sees of a client that left. */
const watch = (name, req, res) => {
  const seen = [];
  const see = (who) => {
    seen.push(who);
    if (seen.length === 2) signal(`left ${name}`).resolve(`${seen.sort()} ${res.writableFinished}`);
  };
  req.on('close', () => see('req'));
  res.on('close', () => see('res'));
};

let sent = 0;
let drains = 0;
const flood = (res, bytes) => {
  while (sent < bytes) {
    const chunk = Buffer.alloc(Math.min(65_536, bytes - sent), sent / 65_536);
    sent += chunk.length;
    if (res.write(chunk)) continue;
    res.once('drain', () => {
      drains++;
      flood(res, bytes);
    });
    return;
  }
  res.end();
};

const routes = {
  page: (_q, _req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(readFileSync('page.html'));
  },
  child: (_q, _req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(readFileSync('child.html'));
  },
  // Each part goes out once the page says it has the one before.
  parts: async (q, _req, res) => {
    const events = q.get('type') === 'text/event-stream';
    res.setHeader('content-type', q.get('type'));
    for (let n = 1; n <= 3; n++) {
      res.write(events ? `data: ${n}\n\n` : `{"n":${n}}\n`);
      await signal(`has ${q.get('type')} ${n}`).promise;
    }
    res.end();
  },
  has: (q, _req, res) => {
    signal(`has ${q.get('part')}`).resolve();
    res.end();
  },
  endless: (q, req, res) => {
    watch(q.get('name'), req, res);
    res.setHeader('content-type', q.get('type') ?? 'application/octet-stream');
    const more = () => {
      while (!res.destroyed && res.write(Buffer.alloc(65_536, 10)));
      if (!res.destroyed) res.once('drain', more);
    };
    more();
  },
  left: async (q, _req, res) => res.end(await signal(`left ${q.get('name')}`).promise),
  flood: (q, _req, res) => flood(res, Number(q.get('bytes'))),
  sent: (_q, _req, res) => res.end(JSON.stringify({ sent, drains })),
  // One message, then silence.
  quiet: (_q, _req, res) => {
    res.setHeader('content-type', 'text/event-stream');
    res.write(`retry: 200\ndata: ${process.pid}\n\n`);
  },
  late: (q, _req, res) => setTimeout(() => res.end('late'), Number(q.get('ms'))),
  never: () => {},
  last: (_q, _req, res) => {
    res.end(Buffer.alloc(1_000_000), () => process.exit());
  },
  die: () => process.exit(),
};

http
  .createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const route = routes[pathname.slice(1) || 'page'];
    if (route) route(searchParams, req, res);
    else res.writeHead(404).end();
  })
  .listen(Number(process.argv[2]), () => console.log('up'));
