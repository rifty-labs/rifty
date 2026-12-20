/**
 * Child side of the sync-fs route (ADR-0539, #914): who answered the request.
 * `XMLHttpRequest` is an absent browser API in Node; the answers are the ones
 * the rifty SW (marked) or a host's server (unmarked) gives.
 */
import { encodeReply } from '@riftydev/kernel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNoCoiChildSyncApi } from './no-coi-child-transport.ts';

function answering(status: number, headers: Record<string, string>, body: Uint8Array) {
  return class {
    status = 0;
    response: ArrayBuffer | null = null;
    responseType = '';
    timeout = 0;
    open() {}
    send() {
      this.status = status;
      this.response = body.slice().buffer;
    }
    getResponseHeader(name: string): string | null {
      const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
      return key === undefined ? null : headers[key]!;
    }
  };
}

function call(status: number, headers: Record<string, string>, body: Uint8Array): unknown {
  vi.stubGlobal('XMLHttpRequest', answering(status, headers, body));
  return createNoCoiChildSyncApi('https://h/rifty/__rifty_sync_fs/c/t').call('stat', {});
}

const sw = { 'Rifty-Sync-Fs': 'v1' };
const octets = { 'Content-Type': 'application/octet-stream' };
const text = new TextEncoder().encode('host');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a child request the rifty SW did not answer', () => {
  it.each([
    ['dev server 404', 404, { 'Content-Type': 'text/plain' }, text],
    ['host 400', 400, { 'Content-Type': 'text/plain' }, text],
    ['proxy 502', 502, { 'Content-Type': 'text/plain' }, text],
    ['proxy 503', 503, { 'Content-Type': 'text/plain' }, text],
    ['proxy 504', 504, { 'Content-Type': 'text/plain' }, text],
    ['host 200 binary', 200, octets, new Uint8Array([0x42])],
    ['host 200 reply-shaped', 200, octets, encodeReply({ ok: true, value: 'host' })],
    ['page fallback', 200, { 'Content-Type': 'text/html' }, text],
  ])('%s → child_process.spawn.service-worker', (_name, status, headers, body) => {
    expect(() => call(status, headers, body)).toThrow(
      expect.objectContaining({
        name: 'NotImplementedError',
        feature: 'child_process.spawn.service-worker',
      }),
    );
  });
});

describe('a child request the rifty SW answered', () => {
  it('returns the owner reply', () => {
    expect(call(200, { ...sw, ...octets }, encodeReply({ ok: true, value: 'owner' }))).toBe(
      'owner',
    );
  });

  it.each([400, 502, 503, 504])('SW %i → outcome unknown, not a refusal', (status) => {
    expect(() => call(status, sw, text)).toThrow(
      `child filesystem transport failed (${status}); mutation outcome unknown`,
    );
  });
});
