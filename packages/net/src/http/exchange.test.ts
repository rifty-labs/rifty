import { expect, it } from 'vitest';
import { exchangeHttp } from './exchange.ts';

// The body never ends: only the signal can.
it('an upload to the outside does not start on a signal already aborted', async () => {
  const exchange = exchangeHttp({
    url: 'http://outside.localhost:9/',
    method: 'POST',
    headers: [],
    body: new ReadableStream(),
    signal: AbortSignal.abort(new Error('gone')),
  });
  await expect(exchange).rejects.toThrow('gone');
});
