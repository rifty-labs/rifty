/**
 * C16: whose answer readiness takes — the program's or rifty's transport — when the controlling SW
 * restarts (new token, same controller) or is replaced (`controllerchange`) around the routed probe.
 * Real readiness, SW control proof, probe, `MessageChannel` and `node:http`; the stand-in is only the
 * browser's `ServiceWorker` (absent in Node): it answers `SW_PING` with its current token, and its
 * 502/503 carry that token, as the SW stamps them.
 */
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PREVIEW_TRANSPORT_ERROR_HEADER } from '@riftydev/io';
import { SW_FRAME_VERSION, SW_PING, SW_PONG, SW_ROUTING_VERSION } from '@riftydev/service-worker';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPreviewReadiness } from './preview-readiness.ts';
import {
  probeControlledPreview,
  proveRiftyServiceWorkerControl,
} from './service-worker-control.ts';

const PREFIX = '/preview/';
const URL_PATH = '/preview/5173/';
/** The readiness bound these rows take; the forever rows end on it. */
const BOUND_MS = 2_000;
/** Readiness waits this long between probes (`ASK_AGAIN_MS`): at most one probe a period. */
const ASK_AGAIN_MS = 100;

let sequence = 0;

class Worker {
  pings = 0;
  dropPings = 0;
  constructor(public token: string) {}
  postMessage(message: unknown, transfer: Transferable[]): void {
    if ((message as { type?: unknown }).type !== SW_PING) return;
    this.pings += 1;
    const port = transfer[0] as MessagePort;
    if (this.dropPings > 0) {
      this.dropPings -= 1;
      port.close();
      return;
    }
    port.postMessage({
      type: SW_PONG,
      from: 'service-worker',
      frameVersion: SW_FRAME_VERSION,
      routingVersion: SW_ROUTING_VERSION,
      previewPrefix: PREFIX,
      transportErrorToken: this.token,
    });
  }
}

class Container extends EventTarget {
  controller: Worker = new Worker(`token-${String(++sequence)}`);
  /** SW idle-thread restart: same controller, a new token. */
  restart(): void {
    this.controller.token = `token-${String(++sequence)}`;
  }
  /** A new SW version takes control. */
  replace(): Worker {
    this.controller = new Worker(`token-${String(++sequence)}`);
    this.dispatchEvent(new Event('controllerchange'));
    return this.controller;
  }
}

interface Answer {
  readonly status: number;
  /** `program`: the guest sets this header itself; `transport`: the SW's own 502/503. */
  readonly from: 'program' | 'transport';
  readonly marker?: string;
}

let server: Server;
let origin: string;
let answer: Answer = { status: 200, from: 'program' };
let sw: Container;

beforeAll(async () => {
  server = createServer((_req, res) => {
    const headers: Record<string, string> = { 'content-type': 'text/plain' };
    if (answer.from === 'transport') headers[PREVIEW_TRANSPORT_ERROR_HEADER] = sw.controller.token;
    else if (answer.marker !== undefined) headers[PREVIEW_TRANSPORT_ERROR_HEADER] = answer.marker;
    res.writeHead(answer.status, headers);
    res.end(answer.from === 'transport' ? 'nothing listens on port 5173' : 'program answer');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

/**
 * One `run.ready` wait. `beforeFetch(n)` runs inside the n-th probe's `fetch`, after the probe read
 * its controller and token: the moment a restart or replacement lands. `beforeProbe(n)` runs before
 * the n-th probe reads them, after the control proof.
 */
async function ready(
  next: Answer,
  beforeFetch: (probe: number) => void = () => {},
  timeoutMs = 10_000,
  beforeProbe: (probe: number) => void = () => {},
): Promise<{ readonly outcome: string; readonly probes: number }> {
  answer = next;
  sw = new Container();
  const container = sw;
  let probes = 0;
  const readiness = createPreviewReadiness({
    timeoutMs,
    subscribe(listener) {
      queueMicrotask(() =>
        listener([
          {
            ownerToken: 'owner',
            ptySid: 'pty',
            ptyRid: 'run',
            port: 5173,
            url: URL_PATH,
            label: 'server',
            source: 'node',
            sid: 'server',
          },
        ]),
      );
      return () => {};
    },
    requestSnapshot() {},
    mountRoute: () => () => {},
    proveServiceWorkerControl: (signal) =>
      proveRiftyServiceWorkerControl({
        container,
        timeoutMs: 2_000,
        previewPrefix: PREFIX,
        signal,
        timers: { setTimeout: (f, ms) => Number(setTimeout(f, ms)), clearTimeout },
      }),
    probe: (url, signal) => {
      beforeProbe(++probes);
      return probeControlledPreview(
        {
          fetch: (path, init) => {
            beforeFetch(probes);
            return fetch(`${origin}${path}`, init);
          },
          serviceWorker: container,
        },
        PREFIX,
        url,
        signal,
      );
    },
  });
  const outcome = await readiness
    .waitFor({ ownerToken: 'owner', ptySid: 'pty', ptyRid: 'run', matches: () => true })
    .then(
      (handle) => `ready ${handle.url}`,
      (error: unknown) => `rejected: ${error instanceof Error ? error.message : String(error)}`,
    );
  await readiness.close();
  return { outcome, probes };
}

const once = (act: () => void) => (probe: number) => {
  if (probe === 1) act();
};

describe('[fault: provenance-lie] preview readiness under SW restart or replacement mid-probe', () => {
  it('takes the program’s answer, any status, with or without its own transport header', async () => {
    const rows: string[] = [];
    const expected: string[] = [];
    for (const status of [200, 404, 500, 502, 503, 504]) {
      for (const marker of [undefined, 'bridge', '']) {
        for (const moment of ['none', 'restart', 'replace'] as const) {
          const act =
            moment === 'restart'
              ? once(() => sw.restart())
              : moment === 'replace'
                ? once(() => sw.replace())
                : undefined;
          const { outcome } = await ready({ status, from: 'program', marker }, act);
          const row = `${String(status)} marker=${String(marker)} ${moment}`;
          rows.push(`${row}: ${outcome}`);
          expected.push(`${row}: ready ${URL_PATH}`);
        }
      }
    }
    expect(rows).toEqual(expected);
  });

  it('takes the program’s answer after a new controller misses its first SW_PING', async () => {
    // The first probe waits out the 2 s of its `SW_PING`; the bound is well past it.
    const { outcome, probes } = await ready(
      { status: 200, from: 'program' },
      undefined,
      15_000,
      once(() => {
        sw.replace().dropPings = 1;
      }),
    );
    expect({ outcome, probes }).toEqual({ outcome: `ready ${URL_PATH}`, probes: 2 });
  });

  it('never takes rifty’s own 502/503 for the program’s, restarted or not', async () => {
    const rows = [];
    for (const moment of ['none', 'restart', 'replace'] as const) {
      const act =
        moment === 'restart'
          ? once(() => sw.restart())
          : moment === 'replace'
            ? once(() => sw.replace())
            : undefined;
      rows.push(
        `503 ${moment}: ${(await ready({ status: 503, from: 'transport' }, act)).outcome}`,
        `502 ${moment}: ${(await ready({ status: 502, from: 'transport' }, act, BOUND_MS)).outcome}`,
      );
    }
    expect(rows).toEqual(
      ['none', 'restart', 'replace'].flatMap((moment) => [
        `503 ${moment}: rejected: Preview readiness routed proof failed with HTTP 503`,
        `502 ${moment}: rejected: Preview readiness timed out after ${String(BOUND_MS)}ms: HTTP 502, nothing listens on port 5173`,
      ]),
    );
  });

  it('ends a wait that never settles on the readiness bound, asking no more often than for a 502', async () => {
    const unsettled = await ready({ status: 200, from: 'program' }, () => sw.replace(), BOUND_MS);
    const noListener = await ready({ status: 502, from: 'transport' }, undefined, BOUND_MS);
    expect(unsettled.outcome).toBe(
      `rejected: Preview readiness timed out after ${String(BOUND_MS)}ms: HTTP 200, the service worker changed while it answered`,
    );
    const most = 1 + BOUND_MS / ASK_AGAIN_MS;
    expect(unsettled.probes).toBeGreaterThan(1);
    expect(unsettled.probes).toBeLessThanOrEqual(most);
    expect(noListener.probes).toBeLessThanOrEqual(most);
  });
});
