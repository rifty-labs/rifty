// min2.cjs, ROW=then, with each server connection's requests; KA sets undici's keepAliveTimeout, ms.
const http = require('node:http');
const conns = [];
const local = http.createServer((req, res) => {
  req.socket.seen.requests.push(req.url);
  if (req.url !== '/hang') res.end('ok');
});
local.on('connection', (socket) => {
  socket.seen = { requests: [], open: true };
  conns.push(socket.seen);
  socket.on('close', () => {
    socket.seen.open = false;
  });
});
local.listen(0, async () => {
  const base = `http://localhost:${local.address().port}`;
  await fetch('data:,');
  const key = Symbol.for('undici.globalDispatcher.1');
  const keepAliveTimeout = Number(process.env.KA);
  if (keepAliveTimeout) globalThis[key] = new globalThis[key].constructor({ keepAliveTimeout });
  const c = new AbortController();
  const hang = fetch(`${base}/hang`, { signal: c.signal }).catch((e) => e.name);
  await new Promise((r) => setTimeout(r, 50));
  await (await fetch(`${base}/whole`)).text();
  c.abort();
  await hang;
  await (await fetch(`${base}/whole`)).text();
  const end = Date.now();
  setTimeout(() => console.log('500 ms after close()', JSON.stringify(conns)), 500);
  local.close(() => console.log('closed after', Date.now() - end));
});
