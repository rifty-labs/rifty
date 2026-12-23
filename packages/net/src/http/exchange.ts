/**
 * One plain HTTP exchange, for `node:http`'s client and, through io's seam (`registerHttpExchange`),
 * Node's `fetch`.
 */
import { type HttpExchange, type HttpExchangeRequest, isLoopbackUrl } from '@riftydev/io';
import { requestSiblingRealm } from '../cross-realm/loopback.ts';
import { claimWon } from '../cross-realm/port-claim.ts';
import { dispatchToPort, isPortBound } from '../registry.ts';
import { transportDecodedHeaders } from './decoded-headers.ts';
import { fetchHttp } from './registry-route.ts';
import { connRefusedError } from './server.ts';

// Bounded ownership-probe window for a cross-realm loopback miss (ADR-0180): an
// owning realm's `accept` is one BroadcastChannel round-trip away (single-digit
// ms), so this is generous headroom; no `accept` within it, and no realm holding
// the port's lock → ECONNREFUSED. The no-listener case pays this latency vs Node's instant refuse (ADR-0180 accepts
// it — loopback-only, in-browser).
const CROSS_REALM_PROBE_MS = 500;

/** The address a refused connection names. */
export function loopbackAddress(hostname: string): string {
  return hostname.includes(':') ? '::1' : '127.0.0.1';
}

/** This realm's registry, then a sibling realm that owns the port: never the machine's own loopback. */
export async function exchangeWithPort(
  port: number,
  address: string,
  request: HttpExchangeRequest,
): Promise<Response> {
  const { url, method, headers, body, signal } = request;
  if (isPortBound(port) || (await claimWon(port))) {
    const init: RequestInit & { duplex: 'half' } = {
      method,
      headers: headers as [string, string][],
      body,
      signal,
      duplex: 'half',
    };
    return dispatchToPort(port, new Request(url, init));
  }
  const refused = connRefusedError(address, port);
  return requestSiblingRealm(port, request, CROSS_REALM_PROBE_MS, refused);
}

export const exchangeHttp: HttpExchange = async (request) => {
  const { url, method, headers, body, signal } = request;
  const target = new URL(url);
  if (isLoopbackUrl(target))
    return exchangeWithPort(Number(target.port || 80), loopbackAddress(target.hostname), request);
  const response = await fetchHttp(url, {
    method,
    headers: headers as [string, string][],
    // Chromium streams no upload over HTTP/1.1.
    body: body && (await new Response(body).arrayBuffer()),
    signal,
  });
  const { status, statusText } = response;
  const shown = transportDecodedHeaders(method, response) ?? response.headers;
  return { status, statusText, headers: shown, body: response.body };
};
