/** A loopback `fetch` that fails: refused, aborted in each phase, reset, a header undici refuses. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  nodeFetch: true,
  // Four refused ports, each a 500 ms probe of the sibling realms.
  drainCapMs: 15_000,
  code: `
    const http = require('node:http');
    const shown = (error) => error instanceof Error
      ? [error.name, error.message, error.code, error.errno, error.syscall, error.address]
      : [String(error)];
    const seen = [];
    const server = http.createServer((req, res) => {
      const closed = (name) => req.on('close', () => seen.push(name + ' closed ' + res.writableEnded));
      if (req.url === '/hang') closed('hang');
      else if (req.url === '/half') { closed('half'); res.write('first'); }
      else if (req.url === '/reset') res.destroy();
      else if (req.url === '/reset-body') { res.write('first'); setTimeout(() => res.destroy(), 20); }
      else {
        let body = '';
        req.on('data', (chunk) => { body += chunk; }).on('end', () => res.end('ok' + body));
      }
    });
    server.listen(0, async () => {
      const { port } = server.address();
      const base = 'http://127.0.0.1:' + port;
      const row = async (name, run) => {
        try {
          console.log(name, JSON.stringify(await run()));
        } catch (error) {
          console.log(name, JSON.stringify(shown(error)), JSON.stringify(shown(error.cause)));
        }
      };
      // Nobody listens there: below what \`listen(0)\` hands out (\`cases/http/dead-port.ts\`).
      const free = 19471;
      for (const host of ['127.0.0.1', '[::1]'])
        await row('refused ' + host, () => fetch('http://' + host + ':' + free + '/'));
      await row('refused localhost', () => fetch('http://localhost:' + free + '/').catch((error) => [error.message, error.cause.code]));
      await row('refused with a body', () => fetch('http://localhost:' + free + '/', { method: 'POST', body: 'x' }).catch((error) => [error.message, error.cause.code]));
      await row('bad port', () => fetch('http://localhost:1/'));

      await row('aborted before', () => fetch(base, { signal: AbortSignal.abort() }));
      await row('aborted before, own reason', () => fetch(base, { signal: AbortSignal.abort(new Error('mine')) }));
      const later = (path, init) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 50);
        return fetch(base + path, { ...init, signal: controller.signal });
      };
      await row('aborted at the head', () => later('/hang'));
      await row('timeout at the head', () => fetch(base + '/hang', { signal: AbortSignal.timeout(50) }));
      await row('aborted in the body', async () => (await later('/half')).text());
      await row('aborted in the upload', () => later('/hang', {
        method: 'POST',
        duplex: 'half',
        body: new ReadableStream({
          start: (controller) => controller.enqueue(Buffer.from('x')),
          cancel: (reason) => { seen.push('upload cancelled ' + reason.name); },
        }),
      }));
      await row('aborted before the first byte of the upload', () => later('/hang', {
        method: 'POST',
        duplex: 'half',
        body: new ReadableStream(),
      }));
      await row('upload past its content-length', () => fetch(base, {
        method: 'POST',
        duplex: 'half',
        headers: { 'content-length': '4' },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.from('abcd'));
            controller.enqueue(Buffer.from('efgh'));
            controller.close();
          },
        }),
      }).then((answer) => answer.text()));
      await row('upload fails', () => fetch(base + '/hang', {
        method: 'POST',
        duplex: 'half',
        body: new ReadableStream({
          start: (controller) => controller.enqueue(Buffer.from('x')),
          pull: (controller) => controller.error(new RangeError('no more')),
        }),
      }));
      await row('reset', () => fetch(base + '/reset'));
      await row('reset in the body', async () => (await fetch(base + '/reset-body')).text());

      // npm undici's own options, given to the dispatcher it shares with \`fetch\`.
      const dispatch = (path, options) => new Promise((resolve, reject) => {
        let body = '';
        globalThis[Symbol.for('undici.globalDispatcher.1')].dispatch({ origin: base, path, method: 'GET', ...options }, {
          onConnect() {}, onHeaders: () => true, onData: (chunk) => { body += chunk; return true; },
          onComplete: () => resolve(body), onError: reject,
        });
      });
      await row('headersTimeout', () => dispatch('/hang', { headersTimeout: 100 }));
      await row('bodyTimeout', () => dispatch('/half', { bodyTimeout: 100 }));
      await row('headersTimeout, an upload slower than it', () => dispatch('/', {
        method: 'POST',
        headersTimeout: 1500,
        body: (async function* () {
          yield Buffer.from('a');
          await new Promise((resolve) => setTimeout(resolve, 3500));
          yield Buffer.from('b');
        })(),
      }));
      await row('timeouts that are kept', () => dispatch('/', { headersTimeout: 5000, bodyTimeout: 5000 }));

      for (const [name, value] of [['transfer-encoding', 'chunked'], ['keep-alive', '5'], ['upgrade', 'x'], ['expect', '100-continue'], ['connection', 'a b']])
        await row(name, () => fetch(base, { headers: { [name]: value } }));
      await row('content-length', () => fetch(base, { method: 'POST', body: 'four', headers: { 'content-length': '9' }, duplex: 'half' }).then((r) => r.status));
      await row('still serves', async () => (await fetch(base)).text());
      while (seen.filter((line) => line.includes('closed')).length < 6) await new Promise((resolve) => setTimeout(resolve, 5));
      console.log(seen.sort().join('\\n'));
      server.close();
    });
  `,
};

export default c;
