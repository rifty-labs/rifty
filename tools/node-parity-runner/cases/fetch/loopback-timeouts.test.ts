/** Undici's 300 s for a head and between two pieces of a body, on a clock that runs them in 200 ms. */
import { expect, it } from 'vitest';
import { runInRifty } from '../../src/run-in-rifty.ts';

it('ends a silent exchange, not a slow upload', async () => {
  const output = await runInRifty({
    kind: 'http',
    nodeFetch: true,
    drainCapMs: 5_000,
    code: `
      const http = require('node:http');
      const { setTimeout: real } = globalThis;
      globalThis.setTimeout = (run, ms, ...rest) => real(run, ms === 300_000 ? 200 : ms, ...rest);
      const server = http.createServer((req, res) => {
        if (req.url === '/hang') return;
        if (req.url === '/half') return void res.write('first');
        let body = '';
        req.on('data', (chunk) => { body += chunk; }).on('end', () => res.end(body));
      });
      server.listen(0, async () => {
        const base = 'http://localhost:' + server.address().port;
        const row = (name, run) => run().then(
          (value) => console.log(name, value),
          (error) => console.log(name, error.message, error.cause.code),
        );
        await row('head', () => fetch(base + '/hang'));
        await row('body', async () => (await fetch(base + '/half')).text());
        await row('upload', async () => (await fetch(base, {
          method: 'POST',
          duplex: 'half',
          body: (async function* () {
            yield Buffer.from('a');
            await new Promise((resolve) => real(resolve, 700));
            yield Buffer.from('b');
          })(),
        })).text());
        server.close();
      });
    `,
  });
  expect(output.trim().split('\n')).toEqual([
    'head fetch failed UND_ERR_HEADERS_TIMEOUT',
    'body terminated UND_ERR_BODY_TIMEOUT',
    'upload ab',
  ]);
});
