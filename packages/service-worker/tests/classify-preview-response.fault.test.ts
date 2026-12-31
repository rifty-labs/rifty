/**
 * [fault: provenance-lie] Every outcome of `classifyPreviewResponse`: a change around the answer —
 * restart, replacement, a concurrent probe's refresh, a `SW_PING` without an answer — is `unsettled`,
 * never the program's and never the transport's. Real `MessageChannel`; the stand-in is the browser's
 * `ServiceWorker`, absent in Node.
 */
import { PREVIEW_TRANSPORT_ERROR_HEADER } from '@riftydev/io';
import { expect, it } from 'vitest';
import {
  SW_FRAME_VERSION,
  SW_PONG,
  SW_ROUTING_VERSION,
  recordSwTransportErrorToken,
} from '../src/protocol.ts';
import { type SwTokenController, classifyPreviewResponse } from '../src/transport-provenance.ts';

interface Row {
  readonly status?: number;
  readonly marker?: string;
  /** The page's proven token at the answer; none: the controller is unproven. */
  readonly cached?: string;
  /** The same before the fetch, where another probe has refreshed it since. */
  readonly cachedBefore?: string;
  /** The token the SW answers `SW_PING` with; none: it does not answer. */
  readonly pong?: string;
  readonly controller?: 'replaced' | 'gone' | 'never';
  readonly aborted?: true;
}

function classify(row: Row): Promise<string> {
  const worker = (): SwTokenController => ({
    postMessage(_ping, [port]) {
      const reply = port as MessagePort;
      if (row.pong === undefined) return reply.close();
      reply.postMessage({
        type: SW_PONG,
        from: 'service-worker',
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
        previewPrefix: '/preview/',
        transportErrorToken: row.pong,
      });
    },
  });
  const before = worker();
  if (row.cached !== undefined) recordSwTransportErrorToken(before, row.cached, '/preview/');
  const after =
    row.controller === undefined ? before : row.controller === 'replaced' ? worker() : null;
  const headers = new Headers();
  if (row.marker !== undefined) headers.set(PREVIEW_TRANSPORT_ERROR_HEADER, row.marker);
  return classifyPreviewResponse(
    { status: row.status ?? 503, headers },
    {
      container: { controller: after },
      controllerBefore: row.controller === 'never' ? null : before,
      cachedTokenBefore: row.cachedBefore ?? row.cached,
      previewPrefix: '/preview/',
      // Short only where nothing answers; else the default 2 s.
      timeoutMs: row.pong === undefined ? 20 : undefined,
      signal: row.aborted ? AbortSignal.abort() : undefined,
    },
  );
}

const rows: readonly (readonly [name: string, row: Row, outcome: string])[] = [
  ['no marker', { cached: 'a' }, 'program'],
  ['a marker on another status', { status: 500, marker: 'a', cached: 'a' }, 'program'],
  ['its own marker, the SW as it was', { marker: 'bridge', cached: 'a', pong: 'a' }, 'program'],
  ['an unproven SW that answers', { status: 200, pong: 'a' }, 'program'],
  ['the token of the SW', { marker: 'a', cached: 'a', pong: 'a' }, 'transport'],
  ['no controller at all', { status: 200, controller: 'never' }, 'transport'],
  ['a restarted SW', { marker: 'bridge', cached: 'a', pong: 'b' }, 'unsettled'],
  ['a restart after the answer', { marker: 'b', cached: 'a', pong: 'c' }, 'unsettled'],
  ['a proven SW, no PONG', { marker: 'bridge', cached: 'a' }, 'unsettled'],
  [
    'a token a concurrent probe refreshed',
    { marker: 'bridge', cached: 'b', cachedBefore: 'a', pong: 'b' },
    'unsettled',
  ],
  ['an unproven SW, a marker', { marker: 'bridge', pong: 'a' }, 'unsettled'],
  ['an unproven SW, no PONG', { status: 200 }, 'unsettled'],
  ['a replaced controller', { status: 200, cached: 'a', controller: 'replaced' }, 'unsettled'],
  ['a controller gone', { status: 200, cached: 'a', controller: 'gone' }, 'unsettled'],
  ['an aborted probe', { status: 200, cached: 'a', aborted: true }, 'unsettled'],
];

it.each(rows)('[fault: provenance-lie] %s', async (_name, row, outcome) => {
  expect(await classify(row)).toBe(outcome);
});
