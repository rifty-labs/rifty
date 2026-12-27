import { Headers } from '@riftydev/io/internal/web-classes';
// Codings both fetch hosts decode before the body reaches rifty (Chromium's
// source streams, undici's `fetch`); any other token and neither decodes.
const TRANSPORT_DECODED = new Set(['gzip', 'x-gzip', 'deflate', 'br', 'zstd']);
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

export function bodyless(method: string, status: number) {
  return method === 'HEAD' || NULL_BODY_STATUSES.has(status);
}

/**
 * The headers the guest sees for a fetch-egress response: without
 * `content-encoding`/`content-length` when the transport decoded the body;
 * `undefined` (the transport's own) when it did not — no body (`HEAD`,
 * null-body status) or a coding the transport passes through (an empty list
 * element included: neither host decodes `gzip,`). A CORS response (`type`
 * `'cors'`, Chromium) shows `content-encoding` only when the server exposes it,
 * `content-length` always: with no coding visible, whether the body was decoded
 * is unknown, so its length is not shown.
 */
export function transportDecodedHeaders(method: string, response: Response): Headers | undefined {
  if (response.body === null) return undefined;
  if (bodyless(method, response.status)) return undefined;
  const coding = response.headers.get('content-encoding');
  if (coding === null) {
    if (response.type !== 'cors' || !response.headers.has('content-length')) return undefined;
    const shown = new Headers(response.headers);
    shown.delete('content-length');
    return shown;
  }
  const tokens = coding.split(',').map((token) => token.trim().toLowerCase());
  if (!tokens.every((token) => TRANSPORT_DECODED.has(token))) return undefined;
  const shown = new Headers(response.headers);
  shown.delete('content-encoding');
  shown.delete('content-length');
  return shown;
}
