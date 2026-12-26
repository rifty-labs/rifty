/**
 * One plain HTTP exchange, for `node:http`'s client and, through io's seam (`registerHttpExchange`),
 * Node's `fetch`.
 */
import {
  type HttpExchange,
  type HttpExchangeRequest,
  hasPortTable,
  isLoopbackUrl,
} from '@riftydev/io';
import { requestSiblingRealm } from '../cross-realm/loopback.ts';
import { claimWon } from '../cross-realm/port-claim.ts';
import { portHolder } from '../cross-realm/realm-life.ts';
import { type PortRegistration, localServer } from '../port-registrations.ts';
import { dispatchToPort, isPortBound } from '../registry.ts';
import { connRefusedError } from './client-upgrade.ts';
import { transportDecodedHeaders } from './decoded-headers.ts';
import { fetchHttp } from './registry-route.ts';

// How often a client asks who holds its port. Without a table of ports, and no realm holding this one:
// one that has just begun to listen may still accept within it, then ECONNREFUSED (ADR-0180).
export const CROSS_REALM_PROBE_MS = 500;

/** The address a refused connection names. */
export function loopbackAddress(hostname: string): string {
  return hostname.includes(':') ? '::1' : '127.0.0.1';
}

/**
 * This realm's registry, then a sibling realm that owns the port: never the machine's own loopback.
 * `server`: the connection was made to it, whoever has the port by now.
 */
export async function exchangeWithPort(
  port: number,
  address: string,
  request: HttpExchangeRequest,
  server?: PortRegistration,
): Promise<Response> {
  const { url, method, headers, body, signal } = request;
  if (server || isPortBound(port) || (await claimWon(port))) {
    const init: RequestInit & { duplex: 'half' } = {
      method,
      headers: headers as [string, string][],
      body,
      signal,
      duplex: 'half',
    };
    const asked = new Request(url, init);
    return server ? server.handler(asked) : dispatchToPort(port, asked);
  }
  const refused = connRefusedError(address, port);
  return requestSiblingRealm(port, request, CROSS_REALM_PROBE_MS, refused);
}

/** Whether a server of the project has `port`, for a socket that connects before it asks anything. */
export async function portAnswers(port: number): Promise<boolean> {
  if (await claimWon(port)) return localServer(port) !== undefined;
  const until = Date.now() + CROSS_REALM_PROBE_MS;
  for (;;) {
    if (await portHolder(port)) return true;
    if (hasPortTable() || Date.now() > until) return false;
    await new Promise((resolve) => setTimeout(resolve, CROSS_REALM_PROBE_MS / 10));
  }
}

/** Chromium streams no upload over HTTP/1.1. An abort does not wait for the rest of it. */
export async function wholeBody(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    new Response(body).arrayBuffer().then(resolve, reject);
  });
}

export const exchangeHttp: HttpExchange = async (request) => {
  const { url, method, headers, body, signal } = request;
  const target = new URL(url);
  if (isLoopbackUrl(target))
    return exchangeWithPort(Number(target.port || 80), loopbackAddress(target.hostname), request);
  const response = await fetchHttp(url, {
    method,
    headers: headers as [string, string][],
    body: body && (await wholeBody(body, signal)),
    signal,
  });
  const { status, statusText } = response;
  const shown = transportDecodedHeaders(method, response) ?? response.headers;
  const landed = response.redirected ? response.url : undefined;
  return { status, statusText, headers: shown, body: response.body, landed };
};
