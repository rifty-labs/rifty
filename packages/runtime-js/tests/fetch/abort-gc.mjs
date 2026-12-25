import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setImmediate, setTimeout } from 'node:timers/promises';

let activeRefs;
let host = '127.0.0.1';
if (process.argv[2] === 'guest') {
  ({ outsideHost: host } = await import('./outside-host.mjs'));
  const { installNodeFetch } = await import('../../src/builtins/fetch/install.ts');
  installNodeFetch();
  ({ activeRefs } = await import('../../src/internal/event-loop-keepalive.ts'));
}

async function collect() {
  for (let i = 0; i < 5; i++) {
    await setImmediate();
    globalThis.gc();
  }
  await setImmediate();
}

async function exchange(phase, reason) {
  const started = Promise.withResolvers();
  const closed = Promise.withResolvers();
  let reply;
  const server = createServer((_, res) => {
    reply = res;
    res.on('close', () => closed.resolve(true));
    if (phase === 'finished') res.end('done');
    else if (['body', 'dropped', 'failed', 'cancel'].includes(phase)) res.write('x');
    else started.resolve();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://${host}:${server.address().port}/`;
  const ac = new AbortController();
  const signal = phase === 'timeout' ? AbortSignal.timeout(1500) : ac.signal;
  try {
    if (phase === 'finished' || phase === 'failed') {
      // Keep the caller alive. Drop the failed Response, retain the spent one.
      const descriptor = Object.getOwnPropertyDescriptor(Request.prototype, 'signal');
      let request;
      Object.defineProperty(Request.prototype, 'signal', {
        ...descriptor,
        get() {
          request = new WeakRef(this);
          return descriptor.get.call(this);
        },
      });
      if (phase === 'failed') {
        const error = await fetch(url, { signal }).then((response) => {
          const read = response.text();
          reply.destroy();
          return read.catch((e) => e.name);
        });
        Object.defineProperty(Request.prototype, 'signal', descriptor);
        await collect();
        return { error, collected: !request.deref(), aborted: signal.aborted };
      }
      const response = await fetch(url, { signal });
      Object.defineProperty(Request.prototype, 'signal', descriptor);
      await response.text();
      await collect();
      return { collected: !request.deref(), bodyUsed: response.bodyUsed, aborted: signal.aborted };
    }
    if (phase === 'cancel') {
      const response = await fetch(url, { signal });
      await collect();
      await response.body.cancel();
      return await bounded(closed.promise);
    }
    if (phase === 'dropped') {
      const [response, body] = await fetch(url, { signal }).then((r) => [
        new WeakRef(r),
        new WeakRef(r.body),
      ]);
      await collect();
      const closedByGC = await bounded(closed.promise);
      await collect();
      return { collected: !response.deref() && !body.deref(), closedByGC, aborted: signal.aborted };
    }
    // Only the first upload keeps a producer that could finish the read.
    let upload;
    const init = { signal };
    const uploading = phase === 'upload' || phase === 'stall';
    if (uploading) {
      const blob = new Blob(['x']);
      blob.stream = () =>
        new ReadableStream({
          start(controller) {
            if (phase === 'upload') upload = controller;
          },
          pull() {
            started.resolve();
          },
        });
      Object.assign(init, { method: 'POST', body: blob });
    }
    const result = fetch(url, init)
      .then((response) => {
        const read = response.text();
        started.resolve();
        return read;
      })
      .catch((error) => (error === reason ? 'same reason' : error.name));
    await started.promise;
    await collect();
    if (activeRefs) assert.equal(activeRefs(), 1, phase);
    signal.throwIfAborted();
    if (phase === 'timeout') await once(signal, 'abort');
    else ac.abort(reason);
    const outcome = await bounded(Promise.all([result, uploading ? undefined : closed.promise]));
    upload?.close();
    return outcome?.[0] ?? 'pending';
  } finally {
    server.closeAllConnections();
    server.close();
    if (activeRefs) assert.equal(activeRefs(), 0, phase);
  }
}

function bounded(promise) {
  return Promise.race([promise, setTimeout(2000, undefined, { ref: false })]);
}

const rows = {};
for (const phase of [
  'headers',
  'body',
  'timeout',
  'upload',
  'stall',
  'finished',
  'failed',
  'cancel',
  'dropped',
]) {
  rows[phase] = await exchange(phase);
}
rows.headerFalsy = await exchange('headers', false);
rows.bodyFalsy = await exchange('body', false);
rows.bodyObject = await exchange('body', {});
console.log(JSON.stringify(rows));
