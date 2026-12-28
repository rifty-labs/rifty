/**
 * One plain HTTP exchange, for `node:http`'s client and, through io's seam (`registerHttpExchange`),
 * Node's `fetch`.
 */
import {
  type HttpExchange,
  type HttpExchangeRequest,
  deferTask,
  hasPortTable,
  isLoopbackUrl,
} from '@riftydev/io';
import { wholeBody } from '@riftydev/io/internal/primitives';
import { Request } from '@riftydev/io/internal/web-classes';
import { requestSiblingRealm } from '../cross-realm/loopback.ts';
import { claimWon } from '../cross-realm/port-claim.ts';
import { portHolder } from '../cross-realm/realm-life.ts';
import { localServer } from '../port-registrations.ts';
import { dispatchToPort, isPortBound } from '../registry.ts';
import { connRefusedError } from './client-upgrade.ts';
import { dnsFamily } from './connect-options.ts';
import { transportDecodedHeaders } from './decoded-headers.ts';
import { fetchHttp } from './registry-route.ts';

// How often a client asks who holds its port. Without a table of ports, and no realm holding this one:
// one that has just begun to listen may still accept within it, then ECONNREFUSED (ADR-0180).
export const CROSS_REALM_PROBE_MS = 500;

/** The address of a loopback host; `family`: the one its name is looked up to. */
export function loopbackAddress(hostname: string, family?: unknown): string {
  const six = hostname.includes(':') || (hostname === 'localhost' && dnsFamily(family) === 6);
  return six ? '::1' : '127.0.0.1';
}

export function requestOf({ url, method, headers, body, signal }: HttpExchangeRequest): Request {
  const init: RequestInit & { duplex: 'half' } = {
    method,
    headers: headers as [string, string][],
    body,
    signal,
    duplex: 'half',
  };
  return new Request(url, init);
}

/** `claimWon`, and its server is bound: that takes a tick. */
async function bindWon(port: number): Promise<boolean> {
  if (!(await claimWon(port))) return false;
  await new Promise<void>(deferTask);
  return true;
}

/** This realm's registry, then a sibling realm that owns the port: never the machine's own loopback. */
export async function exchangeWithPort(
  port: number,
  address: string,
  request: HttpExchangeRequest,
  refed?: () => boolean,
): Promise<Response> {
  if (isPortBound(port) || (await bindWon(port))) return dispatchToPort(port, requestOf(request));
  const refused = connRefusedError(address, port);
  return requestSiblingRealm(port, request, CROSS_REALM_PROBE_MS, refused, undefined, refed);
}

/**
 * Who has `port` in the project (`portHolder`; 0: nobody), for a socket that connects before it asks
 * anything.
 */
export async function portAnswers(port: number): Promise<number> {
  if (await bindWon(port)) return localServer(port) ? 1 : 0;
  const until = Date.now() + CROSS_REALM_PROBE_MS;
  for (;;) {
    const holder = await portHolder(port, hasPortTable());
    if (holder || hasPortTable() || Date.now() > until) return holder;
    await new Promise((resolve) => setTimeout(resolve, CROSS_REALM_PROBE_MS / 10));
  }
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
