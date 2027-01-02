/**
 * One plain HTTP exchange, for `node:http`'s client and, through io's seam (`registerHttpExchange`),
 * Node's `fetch`.
 */
import { type HttpExchange, deferTask, hasPortTable, isLoopbackUrl } from '@riftydev/io';
import { bareHost, isIP } from '@riftydev/io/internal';
import { wholeBody } from '@riftydev/io/internal/primitives';
import { askSiblingRealm } from '../cross-realm/loopback.ts';
import { claimWon } from '../cross-realm/port-claim.ts';
import { portHolder } from '../cross-realm/realm-life.ts';
import {
  type PortAnswer,
  type PortRequest,
  arriving,
  askHandler,
  responseOf,
} from '../port-exchange.ts';
import { localServer } from '../port-registrations.ts';
import { getHandler } from '../registry.ts';
import { connRefusedError } from './client-upgrade.ts';
import { dnsFamily } from './connect-options.ts';
import { transportDecodedHeaders } from './decoded-headers.ts';
import { fetchHttp } from './registry-route.ts';

// How often a client asks whether its port's holder still has it.
export const CROSS_REALM_PROBE_MS = 500;

/** The address of a loopback host, as a refusal names it: a literal as it is written, a name by `family`. */
export function askedAddress(host: string, family?: unknown): string {
  // `127.1`: `127.0.0.1`.
  const literal = bareHost(host.replace(/^\[|\]$/g, ''));
  if (isIP(literal)) return literal;
  return dnsFamily(family) === 6 ? '::1' : '127.0.0.1';
}

/** `url` at the address its client connects to, for its server (`server-socket.ts`). */
export function urlAt(url: string, address: string): string {
  const at = new URL(url);
  if (askedAddress(at.hostname) === address) return url;
  at.hostname = address.includes(':') ? `[${address}]` : address;
  return at.href;
}

/** `claimWon`, and its server is bound: that takes a tick. */
async function bindWon(port: number): Promise<boolean> {
  if (!(await claimWon(port))) return false;
  await new Promise<void>(deferTask);
  return true;
}

/** This realm's registry, then a sibling realm that owns the port: never the machine's own loopback. */
export async function askPort(
  port: number,
  address: string,
  request: PortRequest,
  refed?: () => boolean,
): Promise<PortAnswer> {
  const handler = getHandler(port) ?? ((await bindWon(port)) ? getHandler(port) : null);
  if (handler) return askHandler(handler, arriving(request));
  const refused = connRefusedError(address, port);
  return askSiblingRealm(port, request, CROSS_REALM_PROBE_MS, refused, undefined, refed);
}

/** `askPort` for a client that has fetch's classes. */
export const exchangeWithPort = async (...asked: Parameters<typeof askPort>): Promise<Response> =>
  responseOf(await askPort(...asked));

/**
 * Who has `port` in the project (`portHolder`; 0: nobody), for a socket that connects before it asks
 * anything.
 */
export async function portAnswers(port: number): Promise<number> {
  if (await bindWon(port)) return localServer(port) ? 1 : 0;
  return portHolder(port, hasPortTable());
}

export const exchangeHttp: HttpExchange = async (request) => {
  const { url, method, headers, body, signal } = request;
  const target = new URL(url);
  if (isLoopbackUrl(target))
    return exchangeWithPort(Number(target.port || 80), askedAddress(target.hostname), request);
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
