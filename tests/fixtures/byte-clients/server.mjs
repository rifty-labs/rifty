import { createServer } from 'node:http';
import { brotliCompressSync } from 'node:zlib';

let connections = 0;
const text = async (req) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
};

/** Routes of a REST API of Discord's shape, and of a server with its moods. */
export const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  const json = (value, status = 200) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  if (pathname === '/json') json({ method: req.method, url: req.url, id: req.headers['x-id'] });
  else if (pathname === '/echo') req.pipe(res);
  else if (pathname === '/big') res.end(Buffer.alloc(3_000_000, 'rifty'));
  else if (pathname === '/br')
    res
      .writeHead(200, { 'content-encoding': 'br' })
      .end(brotliCompressSync('привет '.repeat(9999)));
  else if (pathname === '/open') {
    res.write('first');
    res.on('close', () => {
      connections++;
    });
  } else if (pathname === '/left') json(connections);
  else if (pathname === '/drop') req.socket.destroy();
  else if (pathname === '/cut') {
    res.write('half');
    setTimeout(() => res.destroy(), 20);
  } else if (pathname === '/v10/channels/1/messages') {
    const { content } = JSON.parse(await text(req));
    if (content === 'too much')
      return json({ message: 'Invalid Form Body', code: 50035, errors: {} }, 400);
    json({
      id: '7',
      content,
      auth: req.headers.authorization,
      reason: req.headers['x-audit-log-reason'],
    });
  } else if (pathname === '/v10/users/@me') json({ id: '1', username: 'bot' });
  else json({ message: '404: Not Found', code: 0 }, 404);
});

if (process.send) server.listen(0, () => process.send(server.address().port));
