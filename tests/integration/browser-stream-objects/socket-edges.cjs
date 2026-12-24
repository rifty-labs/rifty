// Same table in Node and the installed runtime. The peer drives transport events.
const net = require('node:net');
const http = require('node:http');
const { once } = require('node:events');
const headers = {
  Connection: 'Upgrade',
  Upgrade: 'websocket',
  'Sec-WebSocket-Version': '13',
  'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
};
const switching =
  'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n';
const readers = ['none', 'flowing', 'paused', 'readable'];
function* cells() {
  for (const kind of ['GET', 'POST', 'client', 'server', 'framed']) {
    const edges = kind === 'framed' ? ['bytes', 'abort'] : ['empty', 'bytes', 'abort'];
    if (kind === 'client' || kind === 'server') edges.push('close', 'deferred');
    if (kind === 'server') edges.push('send');
    for (const edge of edges)
      for (const reader of readers) {
        const actions = ['none'];
        const triggers = ['end', 'finish'];
        if ((kind === 'GET' || kind === 'POST') && edge !== 'abort') triggers.push('res.close');
        if (edge === 'close' || edge === 'deferred') triggers.push('reply');
        if (
          edge === 'close' ||
          edge === 'deferred' ||
          edge === 'send' ||
          (kind === 'framed' && edge === 'bytes') ||
          ((kind === 'GET' || kind === 'POST') && edge !== 'abort')
        )
          triggers.push('late');
        for (const trigger of triggers)
          for (const action of ['destroy', 'error', 'end'])
            for (const when of ['sync', 'tick', 'microtask', 'immediate', 'timer'])
              actions.push(`${trigger}:${action}:${when}`);
        for (const action of actions) yield { kind, edge, reader, action };
      }
  }
}

// The cells a side leaves open — live Node's, and rifty's declared ones (`socket-edges.ts`: a framed
// abort, no client FIN after an upgrade): nothing more arrives, so they are read after 300 ms. Every
// other cell is read at its 'close', never by a clock (the test counts rifty's open cells).
function staysOpen({ kind, edge, reader, action }) {
  const [trigger, op] = action.split(':');
  const idle = reader === 'none' || reader === 'paused';
  if (kind === 'framed')
    return edge === 'abort' || (idle && (trigger === 'none' || trigger === 'end' || op === 'end'));
  if (kind !== 'client' && kind !== 'server') return false;
  if (kind === 'server' && (edge === 'empty' || edge === 'bytes')) return true;
  if (idle && (edge === 'close' || edge === 'deferred' || edge === 'bytes')) return true;
  return kind === 'server' && edge === 'abort' && (trigger === 'none' || trigger === 'finish');
}

async function run({ kind, edge, reader, action }) {
  const [trigger, op, when] = action.split(':');
  let scheduled;
  const events = [];
  let target;
  let peer;
  let closed = false;
  let reached = false;
  let responded = false;
  let complete;
  const done = new Promise((resolve) => {
    complete = resolve;
  });
  // destroyed / writableFinished / readableEnded, '?' when absent.
  const flags = () =>
    [target.destroyed, target.writableFinished, target.readableEnded]
      .map((b) => (b === undefined ? '?' : Number(b)))
      .join('');
  function lateFinish() {
    if (trigger === 'late')
      target.on('finish', () => {
        note('finish');
        schedule('late');
      });
  }
  function note(name) {
    events.push(`${name}@${flags()}`);
    schedule(name);
  }
  function schedule(name) {
    if (name !== trigger || reached) return;
    reached = true;
    scheduled = new Promise((resolve) => {
      function perform() {
        events.push(`act@${flags()}`);
        try {
          if (op === 'end') target.end();
          else target.destroy(op === 'error' ? new Error('local') : undefined);
        } catch (e) {
          events.push(`throw:${e.feature ?? e.code ?? e.name}`);
        }
        resolve();
      }
      if (when === 'tick') process.nextTick(perform);
      else if (when === 'microtask') queueMicrotask(perform);
      else if (when === 'immediate') setImmediate(perform);
      else if (when === 'timer') setTimeout(perform, 0);
      else perform();
    });
  }
  const ws = kind === 'server' || kind === 'client';
  const frame = (server, close) =>
    Buffer.from(
      close ? (server ? '880203e8' : '88820000000003e8') : server ? '810161' : '81810000000061',
      'hex',
    );
  function consume(data) {
    if (!ws) return;
    if (data[0] !== 0x88) {
      note('data');
      return;
    }
    const masked = (data[1] & 128) !== 0;
    const code = masked
      ? ((data[6] ^ data[2]) << 8) + (data[7] ^ data[3])
      : data[2] * 256 + data[3];
    note(`close:${code}`);
    if (responded) return;
    responded = true;
    const reply = () => {
      target.end(frame(kind === 'server', true), (e) => note(`reply:${e?.code ?? 'ok'}`));
      lateFinish();
      schedule('reply');
    };
    if (edge === 'deferred') setImmediate(reply);
    else reply();
  }
  function observe(s) {
    target = s;
    s.on('error', (e) => note(`error:${e.code ?? e.message}`));
    s.on('end', () => note('end'));
    if (trigger !== 'late') s.on('finish', () => note('finish'));
    s.on('close', () => {
      note('close');
      closed = true;
      complete();
    });
    if (reader === 'flowing') s.on('data', consume);
    if (reader === 'paused') s.pause?.();
    if (reader === 'readable')
      s.on('readable', () => {
        for (;;) {
          const chunk = s.read();
          if (chunk === null) break;
          consume(chunk);
        }
      });
  }
  function openServer() {
    if (ws) return http.createServer();
    if (kind === 'framed') {
      return net.createServer((s) => {
        observe(s);
        setImmediate(() => {
          if (edge === 'abort') req.destroy();
          else {
            s.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');
            lateFinish();
          }
        });
      });
    }
    if (edge === 'abort') {
      return net.createServer((s) => {
        s.on('error', () => {});
        s.once('data', () => s.destroy());
      });
    }
    return http.createServer((q, r) => {
      q.on('end', () => r.end(edge === 'empty' ? '' : 'ok'));
      q.resume();
    });
  }
  const server = openServer();
  let incoming;
  if (ws)
    server.on('upgrade', (_, s) => {
      incoming = s;
      s.write(switching);
    });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const opts = { agent: false, host: '127.0.0.1', port: server.address().port };
  const req = http.request({
    ...opts,
    method: kind === 'POST' ? 'POST' : 'GET',
    ...(ws ? { headers } : {}),
  });
  req.on('error', () => {});
  if (!ws && kind !== 'framed' && edge === 'abort') req.on('socket', observe);
  req.on('response', (res) => {
    if (kind !== 'framed') {
      observe(res.socket);
      res.on('end', () => {
        note('res.end');
        lateFinish();
      });
      res.on('close', () => note('res.close'));
    }
    res.resume();
  });
  const upgraded = ws ? once(req, 'upgrade') : null;
  req.end(kind === 'POST' ? 'body' : undefined);
  if (ws) {
    const [, client] = await upgraded;
    peer = kind === 'client' ? incoming : client;
    observe(kind === 'client' ? client : incoming);
    peer.on('error', () => {});
    // HTTP upgrade leaves the Node server half-open. A responding peer
    // completes the closing handshake after consuming our reply.
    if (edge === 'close' || edge === 'deferred') peer.once('data', () => peer.end());
    peer.resume?.();
    if (edge === 'abort') peer.destroy();
    else if (edge === 'empty') peer.end();
    else if (edge === 'bytes') peer.end(frame(kind === 'client', false));
    else if (edge === 'send') {
      target.end(frame(true, false));
      lateFinish();
    } else peer.write(frame(kind === 'client', true));
  }
  let timer;
  if (!staysOpen({ kind, edge, reader, action })) await done;
  else
    await Promise.race([
      done,
      new Promise((resolve) => {
        timer = setTimeout(resolve, 300);
      }),
    ]);
  clearTimeout(timer);
  await scheduled;
  await new Promise((resolve) => setImmediate(resolve));
  const result = { events: [...events], state: target ? flags() : 'no socket', closed, reached };
  target?.destroy();
  peer?.destroy();
  req.destroy();
  server.close();
  return result;
}

(async () => {
  const queue = [...cells()];
  const table = {};
  const pending = new Set();
  // A cell that never closes, named, before the runner's 120 s kill.
  const hung = setTimeout(() => {
    console.error(`no close: ${[...pending].join(' ')}`);
    console.log(`@@EDGES ${JSON.stringify(table)}`);
    process.exit(1);
  }, 100_000);
  async function worker() {
    while (queue.length) {
      const cell = queue.shift();
      const id = Object.values(cell).join('/');
      pending.add(id);
      table[id] = await run(cell);
      pending.delete(id);
    }
  }
  await Promise.all(Array.from({ length: 20 }, worker));
  clearTimeout(hung);
  console.log(`@@EDGES ${JSON.stringify(table)}`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
