// Two connections to the program's own server: one answered whole, one aborted at its head; ROW=then adds one more request after.
const http = require('node:http');
const t0 = Date.now();
const at = (what) => console.log(what, 'at', Date.now() - t0);
process.on('exit', () => at('exit'));
const local = http.createServer((req, res) => {
  if (req.url === '/hang') return;
  res.end('ok');
});
local.listen(0, async () => {
  const base = `http://localhost:${local.address().port}`;
  const c = new AbortController();
  const hang = fetch(`${base}/hang`, { signal: c.signal }).catch((e) => e.name);
  await new Promise((r) => setTimeout(r, 50));
  await (await fetch(`${base}/whole`)).text();
  c.abort();
  console.log('hang', await hang);
  if (process.env.ROW === 'then') await (await fetch(`${base}/whole`)).text();
  at('end');
  local.close(() => at('closed'));
});
