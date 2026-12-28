import { createServer } from 'node:http';

/** Tells what came; answers as `x-do` says. */
export const answer = (req, res) => {
  let body = '';
  req.on('error', () => {});
  req.setEncoding('latin1').on('data', (part) => {
    body += part;
  });
  req.on('end', () => {
    const act = JSON.parse(req.headers['x-do'] ?? '{}');
    const raw = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2)
      if (!/^(x-do|host)$/i.test(req.rawHeaders[i]))
        raw.push(`${req.rawHeaders[i]}=${req.rawHeaders[i + 1]}`);
    // Outside it is the browser that sends them.
    const seen = [req.method, req.url, act.outside ? '' : raw.join('|'), body].join(' ~ ');
    try {
      if (act.info) res.writeProcessing();
      if (act.info) res.writeEarlyHints({ link: '</a.css>; rel=preload' });
      if (act.raw) {
        req.socket.end(act.raw);
        return;
      }
      const head = [act.message, act.headers].filter((given) => given !== undefined);
      res.writeHead(act.status ?? 200, ...head);
      if (act.trailers) {
        res.write('x');
        res.addTrailers(act.trailers);
      }
      res.end(act.status ? 'body' : seen);
    } catch {
      // What rifty refuses by name: the client's line tells.
      res.destroy();
    }
  });
};

export const server = createServer(answer);
server.keepAliveTimeout = 500;
server.on('connect', (req, socket) => {
  socket.on('error', () => {});
  socket.end(`HTTP/1.1 200 OK\r\n\r\nCONNECT ${req.url}`);
});
if (process.argv[2] === 'serve')
  server.listen(Number(process.argv[3] ?? 0), () => {
    process.send?.(server.address().port);
    console.log('up');
  });
