/** What an `EventSource` is told; that Chromium's then connects again: `tests/browser-unit/preview-streams.spec.ts`. */
import { PREVIEW_TRANSPORT_ERROR_HEADER } from '@riftydev/io';
import { expect, it } from 'vitest';
import { forEventSource } from './route-preview.ts';

const events = new Request('http://localhost/', {
  headers: { accept: 'text/event-stream' },
  cache: 'no-store',
});
const headers = { 'content-type': 'text/event-stream; charset=utf-8' };
const failed = (token: string) =>
  new Response('gone', { status: 502, headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: token } });
const broken = () => {
  let parts = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (parts++ === 0) controller.enqueue(new TextEncoder().encode('data: 1\n\n'));
      else controller.error(new Error('socket hang up'));
    },
  });
};

it('a server that is gone is a failed connection, by the token of this service worker alone', () => {
  expect(forEventSource(events, failed('mine'), 'mine').type).toBe('error');
  expect(forEventSource(events, failed('spoofed'), 'mine').status).toBe(502);
});

it('a stream that breaks ends; one that is left is cancelled', async () => {
  const ended = forEventSource(events, new Response(broken(), { headers }), 'mine');
  expect(ended.headers.get('content-type')).toBe(headers['content-type']);
  expect(await ended.text()).toBe('data: 1\n\n');
  let left: unknown;
  const open = new ReadableStream({
    cancel(reason) {
      left = reason;
    },
  });
  await forEventSource(events, new Response(open, { headers }), 'mine').body?.cancel('closed');
  expect(left).toBe('closed');
});

it('any other request has the answer as it is, broken too', async () => {
  // As an `EventSource` sends it, for a file: no event stream comes back.
  await expect(forEventSource(events, new Response(broken()), 'mine').text()).rejects.toThrow(
    'socket hang up',
  );
  const fetched = new Request('http://localhost/', { headers: { accept: 'text/event-stream' } });
  await expect(
    forEventSource(fetched, new Response(broken(), { headers }), 'mine').text(),
  ).rejects.toThrow('socket hang up');
  expect(forEventSource(fetched, failed('mine'), 'mine').status).toBe(502);
});

it('a request no EventSource sends, by its method, has a broken stream broken (C04)', async () => {
  for (const method of ['POST', 'PUT']) {
    const chat = new Request(events, { method, body: '{}' });
    await expect(
      forEventSource(chat, new Response(broken(), { headers }), 'mine').text(),
    ).rejects.toThrow('socket hang up');
    expect(forEventSource(chat, failed('mine'), 'mine').type).toBe('error');
  }
});
