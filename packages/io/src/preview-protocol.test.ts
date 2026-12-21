/**
 * Unit tests for the preview-protocol addressing primitives (ADR-0036).
 *
 * The behaviour pinned here is the same contract `@riftydev/service-worker`'s
 * `matchPreviewUrl` used to encode inline. Existing SW tests
 * (`packages/service-worker/tests/preview-bridge.test.ts`) still cover the
 * back-compat adapter shape; this suite covers the canonical helpers
 * directly so the io-side regression surface is independent of the SW.
 */
import { describe, expect, it } from 'vitest';
import {
  PREVIEW_LOCAL_HOST,
  PREVIEW_PREFIX_RE,
  PREVIEW_TRANSPORT_ERROR_HEADER,
  isPreviewUpstreamResponse,
  parsePreviewPath,
  synthesizePreviewUrl,
} from './preview-protocol.ts';

describe('parsePreviewPath', () => {
  it('parses /preview/<port>/<suffix> into port and suffix', () => {
    expect(parsePreviewPath('/preview/3000/foo')).toEqual({ port: 3000, rest: '/foo' });
    expect(parsePreviewPath('/preview/8080/foo/bar')).toEqual({ port: 8080, rest: '/foo/bar' });
    expect(parsePreviewPath('/preview/3000/')).toEqual({ port: 3000, rest: '/' });
  });

  it('treats the bare /preview/<port> form as rest = "/"', () => {
    // Matches the legacy SW behaviour: `matchPreviewUrl('/preview/5173')`
    // returned `{ port: 5173, path: '/' }`. parsePreviewPath inherits the
    // same suffix default so downstream URL synthesis is identical.
    expect(parsePreviewPath('/preview/5173')).toEqual({ port: 5173, rest: '/' });
  });

  it('returns null for paths that do not match the /preview/<port>/ shape', () => {
    expect(parsePreviewPath('/')).toBeNull();
    expect(parsePreviewPath('/preview')).toBeNull();
    expect(parsePreviewPath('/preview/notaport/x')).toBeNull();
    expect(parsePreviewPath('/api/preview/3000/')).toBeNull();
  });
});

describe('synthesizePreviewUrl', () => {
  it('stamps the Host a real local dev run would (localhost) — dev-server allow-lists pass untouched', () => {
    expect(synthesizePreviewUrl('/foo')).toBe('http://localhost/foo');
    expect(synthesizePreviewUrl('/')).toBe('http://localhost/');
    expect(synthesizePreviewUrl('')).toBe('http://localhost');
  });

  it('preserves the preview port when supplied (Host-derived consumers keep it)', () => {
    expect(synthesizePreviewUrl('/api/messages', 3321)).toBe('http://localhost:3321/api/messages');
  });
});

describe('exported constants', () => {
  it('PREVIEW_LOCAL_HOST is the literal preview.local', () => {
    expect(PREVIEW_LOCAL_HOST).toBe('preview.local');
  });

  it('PREVIEW_PREFIX_RE matches the documented contract', () => {
    expect(PREVIEW_PREFIX_RE.exec('/preview/3000/foo')).not.toBeNull();
    expect(PREVIEW_PREFIX_RE.exec('/preview/3000')).not.toBeNull();
    expect(PREVIEW_PREFIX_RE.exec('/preview/notaport')).toBeNull();
  });

  it('isPreviewUpstreamResponse distinguishes real upstream HTTP responses from rifty transport errors and status 0', () => {
    const token = 'sw-activation-nonce-1234';
    expect(isPreviewUpstreamResponse(Response.error(), token)).toBe(false);
    expect(isPreviewUpstreamResponse({ status: 0, headers: new Headers() }, token)).toBe(false);
    expect(isPreviewUpstreamResponse({ status: Number.NaN, headers: new Headers() }, token)).toBe(
      false,
    );
    expect(
      isPreviewUpstreamResponse(
        new Response('sw error', {
          status: 503,
          headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'some-token' },
        }),
        '',
      ),
    ).toBe(false);
    expect(isPreviewUpstreamResponse(new Response('ok', { status: 200 }), token)).toBe(true);
    expect(
      isPreviewUpstreamResponse(
        new Response('Blocked request.', {
          status: 403,
          statusText: 'Forbidden',
          headers: { 'content-type': 'text/plain' },
        }),
        token,
      ),
    ).toBe(true);
    expect(isPreviewUpstreamResponse(new Response('not found', { status: 404 }), token)).toBe(true);
    expect(isPreviewUpstreamResponse(new Response('oops', { status: 500 }), token)).toBe(true);
    expect(isPreviewUpstreamResponse(new Response('real 502', { status: 502 }), token)).toBe(true);
    expect(isPreviewUpstreamResponse(new Response('real 503', { status: 503 }), token)).toBe(true);
    // Guest-spoofed x-rifty-preview-error headers on any status cannot forge the per-activation SW token.
    for (const status of [200, 403, 502, 503] as const) {
      expect(
        isPreviewUpstreamResponse(
          new Response('guest spoof', {
            status,
            headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'bridge' },
          }),
          token,
        ),
      ).toBe(true);
    }
    // Non-502/503 statuses are always upstream even if the marker matches.
    expect(
      isPreviewUpstreamResponse(
        new Response('guest 200', {
          status: 200,
          headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: token },
        }),
        token,
      ),
    ).toBe(true);
    // Only rifty-synthesized 502/503 carrying the proven SW token are rejected as transport errors.
    expect(
      isPreviewUpstreamResponse(
        new Response('No client to serve preview port 5173', {
          status: 503,
          headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: token },
        }),
        token,
      ),
    ).toBe(false);
    expect(
      isPreviewUpstreamResponse(
        new Response('preview-port bridge timeout', {
          status: 502,
          headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: token },
        }),
        token,
      ),
    ).toBe(false);
    // Fallback without token: non-empty marker on 502/503 is treated as transport error; empty/absent is upstream.
    expect(
      isPreviewUpstreamResponse(
        new Response('sw error', {
          status: 503,
          headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'sw' },
        }),
      ),
    ).toBe(false);
    expect(
      isPreviewUpstreamResponse(
        new Response('empty marker', {
          status: 503,
          headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: '' },
        }),
      ),
    ).toBe(true);
  });
});
