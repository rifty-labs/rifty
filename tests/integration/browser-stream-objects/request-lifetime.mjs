// Run in a fresh Node process with --expose-gc. The dispatch caller releases
// its Request while one side of the HTTP exchange still needs its abort.
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { Writable, pipeline } from '../../../packages/io/src/index.ts';
import { createHttpServer, dispatchToPort } from '../../../packages/net/src/index.ts';

const discard = process.argv[2] === 'discard';
const abort = new AbortController();
const events = [];
const body = new ReadableStream({
  start(controller) {
    controller.enqueue(new Uint8Array(65535));
    if (!discard) controller.close();
  },
  cancel() {
    events.push('cancel');
  },
});
const replies = [];
const server = createHttpServer((req, res) => {
  replies.push(new WeakRef(res));
  if (req.url === '/done') {
    res.end('done');
    return;
  }
  if (discard) {
    const sink = new Writable({
      write(_chunk, _encoding, done) {
        done(Error('rejected'));
      },
    });
    pipeline(req, sink, (err) => {
      assert.ok(err);
      res.statusCode = 413;
      res.end();
    });
    return;
  }
  req.pause();
  req.on('aborted', () => events.push('aborted'));
  req.on('error', (err) => events.push(err.code));
  req.on('close', () => events.push('request close'));
  res.on('close', () => events.push('response close'));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
try {
  const response = dispatchToPort(
    server.address().port,
    new Request('http://127.0.0.1/', {
      method: 'POST',
      body,
      duplex: 'half',
      signal: abort.signal,
    }),
  ).catch((err) => err.code);
  if (discard) {
    const reply = await response;
    assert.equal(reply.status, 413);
    await reply.text();
  }
  await turn();
  assert.equal(body.locked, discard);
  assert.deepEqual(events, []);
  globalThis.gc();
  await turn();
  globalThis.gc();
  abort.abort();
  await turn();
  // The connection's close is a later turn of the loop.
  if (!discard) while (events.length < 4) await turn();
  if (discard) {
    assert.deepEqual(events, ['cancel']);
    assert.equal(body.locked, false);
  } else {
    assert.deepEqual(events, ['aborted', 'response close', 'ECONNRESET', 'request close']);
    assert.equal(await response, 'ECONNRESET');
    const port = server.address().port;
    const done = () =>
      dispatchToPort(port, new Request('http://127.0.0.1/done')).then((r) => r.text());
    assert.equal(await done(), 'done');
    await turn();
    globalThis.gc();
    await turn();
    globalThis.gc();
    assert.deepEqual(
      replies.map((ref) => ref.deref() === undefined),
      [true, true],
    );
    assert.equal(server.address().port, port);
  }
} finally {
  server.close();
}
