import { PREVIEW_TRANSPORT_ERROR_HEADER } from '@riftydev/io';
import { recordSwTransportErrorToken } from '@riftydev/service-worker';
import { expect, it } from 'vitest';
import { probeControlledPreview } from './service-worker-control.ts';

const probe = (headers: Record<string, string>) => {
  const controller = { postMessage() {} };
  recordSwTransportErrorToken(controller, 'token', '/preview/');
  return probeControlledPreview(
    {
      fetch: async () => new Response('nothing listens on port 5173', { status: 502, headers }),
      serviceWorker: { controller, addEventListener() {}, removeEventListener() {} },
    },
    undefined,
    '/preview/5173/',
    new AbortController().signal,
  );
};

it('tells the bridge’s 502, with its words, from the program’s', async () => {
  expect(await probe({ [PREVIEW_TRANSPORT_ERROR_HEADER]: 'token' })).toEqual({
    ok: false,
    status: 502,
    reason: 'nothing listens on port 5173',
  });
  expect(await probe({})).toEqual({ ok: true, status: 502 });
});
