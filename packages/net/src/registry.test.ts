/**
 * Tests for the port registry.
 *
 * Item 3 (2026-05-25 review): `dispatchToPort` 502 response must be JSON-bodied
 * with `Content-Type: application/json` (not a plain-text body without
 * content-type).
 */

import { PREVIEW_TRANSPORT_ERROR_HEADER } from '@riftydev/io';
import { afterEach, describe, expect, it } from 'vitest';
import { openProgramNet } from './builtins.ts';
import { getPreviewTransportError } from './cross-realm/preview-transport-error.ts';
import { createServer, request } from './http/index.ts';
import { connect } from './net.ts';
import {
  LoopHandle,
  addrInUseError,
  allocateEphemeralPort,
  dispatchToPort,
  isPortBound,
  isPortRegisteredBy,
  listPorts,
  registerPort,
  takeClientPort,
  takeFreePort,
  unregisterPort,
} from './registry.ts';
import type { AddressInfo } from './server-address.ts';
import './http/upgrade-file.fixture.ts';

afterEach(() => {
  for (const p of listPorts()) unregisterPort(p);
});

describe('port occupancy (ADR-0157 review C3)', () => {
  it('isPortBound reflects register/unregister', () => {
    expect(isPortBound(4400)).toBe(false);
    registerPort(4400, () => new Response('ok'));
    expect(isPortBound(4400)).toBe(true);
    unregisterPort(4400);
    expect(isPortBound(4400)).toBe(false);
  });

  it('tracks the exact optional registration owner', () => {
    const owner = Symbol('owner');
    registerPort(4401, () => new Response('ok'), owner);
    expect(isPortRegisteredBy(4401, owner)).toBe(true);
    expect(isPortRegisteredBy(4401, Symbol('other'))).toBe(false);
    unregisterPort(4401);
    expect(isPortRegisteredBy(4401, owner)).toBe(false);
  });

  it('addrInUseError carries the libuv-shaped EADDRINUSE fields', () => {
    const err = addrInUseError('127.0.0.1', 3000) as Error & Record<string, unknown>;
    expect(err.message).toBe('listen EADDRINUSE: address already in use 127.0.0.1:3000');
    expect(err.code).toBe('EADDRINUSE');
    expect(err.errno).toBe(-98);
    expect(err.syscall).toBe('listen');
    expect(err.address).toBe('127.0.0.1');
    expect(err.port).toBe(3000);
  });
});

describe('the connections of one program of a realm', () => {
  it("one it unref'd holds no loop, and is still open at the program's end", () => {
    const earlier = new LoopHandle();
    earlier.unref();
    const program = openProgramNet();
    const own = new LoopHandle();
    expect(program.holdLoop()).toBe(true);
    own.unref();
    expect([program.holdLoop(), program.end()]).toEqual([false, true]);
    own.end();
    // The earlier program's: `ref()` does not make it this one's.
    earlier.ref();
    expect([program.holdLoop(), program.end()]).toEqual([false, false]);
    earlier.end();
  });

  it("its server hears no WebSocket upgrade after the program's end", async () => {
    const program = openProgramNet();
    const heard: string[] = [];
    const left = createServer().on('upgrade', () => heard.push('left'));
    const { port } = await new Promise<AddressInfo>((listening) =>
      left.listen(0, () => listening(left.address() as AddressInfo)),
    );
    expect(program.end()).toBe(false);
    const headers = {
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-key': 'AQIDBAUGBwgJCgsMDQ4PEA==',
    };
    const failed = new Promise((done) =>
      request({ port, headers, createConnection: connect }).on('error', done).end(),
    );
    expect(await failed).toMatchObject({ code: 'ECONNREFUSED' });
    expect(heard).toEqual([]);
  });
});

describe('allocateEphemeralPort — virtual ephemeral allocator', () => {
  it('returns an unbound port in the ephemeral range without reserving it', () => {
    const p = allocateEphemeralPort();
    expect(p).toBeGreaterThanOrEqual(49152);
    expect(p).toBeLessThanOrEqual(65535);
    // Allocation alone does not register — the caller (listen) registers.
    expect(isPortBound(p)).toBe(false);
  });

  it('skips ports already registered in the realm', () => {
    const first = allocateEphemeralPort();
    registerPort(first, () => new Response('ok'));
    const second = allocateEphemeralPort();
    expect(second).not.toBe(first);
    expect(isPortBound(second)).toBe(false);
  });

  it('is deterministic from a clean registry (scans from the range base)', () => {
    const a = allocateEphemeralPort();
    const b = allocateEphemeralPort();
    // No registration between calls → same free port each time (no hidden state).
    expect(a).toBe(b);
  });
});

describe('dispatchToPort — no listener path', () => {
  it('returns a JSON-bodied 502 with out-of-band transport provenance and no synthetic HTTP header', async () => {
    const response = await dispatchToPort(9999, new Request('http://x/'));
    expect(response.status).toBe(502);
    expect(response.headers.get('content-type')).toMatch(/application\/json/);
    expect(response.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER)).toBeNull();
    expect(getPreviewTransportError(response)).toBe('no-listener');
    const body = await response.json();
    expect(body).toEqual({ error: 'no_listener', port: 9999 });
  });
});

describe('dispatchToPort — listener path is untouched', () => {
  it('routes a request through a registered handler', async () => {
    registerPort(3000, (_req) => new Response('ok', { status: 200 }));
    const response = await dispatchToPort(3000, new Request('http://x/'));
    expect(response.status).toBe(200);
    expect(getPreviewTransportError(response)).toBeUndefined();
    expect(await response.text()).toBe('ok');
  });

  it('relays an upstream 403 without transport-error provenance', async () => {
    registerPort(
      3001,
      (_req) =>
        new Response('Blocked request.', {
          status: 403,
          statusText: 'Forbidden',
          headers: { 'content-type': 'text/plain' },
        }),
    );
    const response = await dispatchToPort(3001, new Request('http://evil.example:3001/'));
    expect(response.status).toBe(403);
    expect(response.statusText).toBe('Forbidden');
    expect(getPreviewTransportError(response)).toBeUndefined();
    expect(await response.text()).toBe('Blocked request.');
  });
});

it('clients of one realm have ports of their own, until they leave them', () => {
  const all = Array.from({ length: 16_384 }, takeClientPort);
  expect(new Set(all.map(({ port }) => port)).size).toBe(16_384);
  expect([takeClientPort().port, takeFreePort('bytes')]).toEqual([0, 0]);
  const [first, ...others] = all;
  first?.leave();
  expect(takeFreePort('bytes')).toBe(first?.port);
  for (const { leave } of others) leave();
});
