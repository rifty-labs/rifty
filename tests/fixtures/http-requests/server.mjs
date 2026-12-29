import { createServer } from 'node:http';
import net from 'node:net';

/** Tells what came; answers as `x-do` says. */
export const answer = (req, res) => {
  let body = '';
  req.on('error', () => {});
  req.setEncoding('latin1').on('data', (part) => {
    body += part;
  });
  req.on('end', () => {
    const act = JSON.parse(req.headers['x-do'] ?? '{}');
    if (act.late) setTimeout(tell, 200, act);
    else tell(act);
  });
  const tell = (act) => {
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
  };
};

export const server = createServer(answer);
server.keepAliveTimeout = 500;
server.on('connect', (req, socket) => {
  socket.on('error', () => {});
  socket.end(`HTTP/1.1 200 OK\r\n\r\nCONNECT ${req.url}`);
});
server.on('upgrade', (req, socket) => {
  const url = `UPGRADE ${req.url}`;
  socket.end(`HTTP/1.1 401 No\r\nContent-Length: ${url.length}\r\n\r\n${url}`);
});

const OK = 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok';
const REPLIES = {
  early: `HTTP/1.1 103 Early Hints\r\nLink: x\r\n\r\n${OK}`,
  chunks: 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nbad\r\n0\r\n\r\n',
  cut: 'HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nok',
  'status 99': 'HTTP/1.1 099 Low\r\n\r\nok',
  'status 1000': 'HTTP/1.1 1000 High\r\n\r\nok',
  'status abc': 'HTTP/1.1 abc OK\r\n\r\nok',
  'header name': 'HTTP/1.1 200 OK\r\nX Y: 1\r\n\r\nok',
  'status 200OK': 'HTTP/1.1 200OK\r\n\r\nok',
  'header control': 'HTTP/1.1 200 OK\r\nX: a\x01b\r\n\r\nok',
  'line ends first': `\r\n${OK}`,
  'version 2.0': OK.replace('1.1', '2.0'),
  'version 1.9': OK.replace('1.1', '1.9'),
  HT: 'HT',
  trailers: 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nok\r\n0\r\nX-T: t\r\n\r\n',
  upgrade: 'HTTP/1.1 101 Go\r\nConnection: Upgrade\r\nUpgrade: chat\r\n\r\n',
  'length twice': OK.replace('\r\n\r\n', '\r\nContent-Length: 2\r\n\r\n'),
  smtp: '220 mail.example ESMTP ready\r\n\r\n',
  text: 'hello',
};
/** A `net.Server` that answers HTTP by its own bytes. */
export const raw = net.createServer((socket) => {
  let got = '';
  let told = false;
  socket.on('error', () => {});
  socket.setEncoding('latin1').on('data', (part) => {
    got += part;
    const [head, ...rest] = got.split('\r\n\r\n');
    const body = rest.join('\r\n\r\n');
    const name = decodeURIComponent(/^\S+ \/(\S*)/.exec(head)[1]);
    // In a turn of its own: what the client's parser refuses is no throw of this program.
    if (REPLIES[name]) setImmediate(() => socket.end(REPLIES[name]));
    else if (name === 'expect') {
      if (!told) socket.write('HTTP/1.1 100 Continue\r\n\r\n');
      told = true;
      if (body === 'body') socket.end(OK);
    } else if (/(^|\r\n)0\r\n\r\n$/.test(body)) {
      const text = JSON.stringify([/x-case[^\r]*/i.exec(head)?.[0], body]);
      const answer = `HTTP/1.1 200 OK\r\nContent-Length: ${text.length}\r\n\r\n${text}`;
      socket.end(answer, 'latin1');
    }
  });
});
if (process.argv[2] === 'serve') {
  const port = Number(process.argv[3] ?? 0);
  server.listen(port, () =>
    raw.listen(port && port + 1, () => {
      process.send?.([server.address().port, raw.address().port]);
      console.log('up');
    }),
  );
}
