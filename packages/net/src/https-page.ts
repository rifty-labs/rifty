/**
 * A request to an `https.Server` of the project made as an exchange (ADR-0739): a TLS client asks for it.
 * For a page that is one in the server's process, for a program's `fetch` one in its own.
 */
import { Response } from '@riftydev/io/internal/web-classes';
import type { ClientRequest, ClientResponse } from './http/client.ts';
import { HttpsAgent } from './https-agent.ts';
import { type PortAnswer, type PortRequest, headerIn } from './port-exchange.ts';

/** Of the connection between that client and the server, not of the page's. */
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding']);

/** Only a page's says what it is for; Node's own `fetch` does not. */
export const isPageRequest = ({ target, headers }: PortRequest): boolean =>
  target === undefined && headerIn(headers, 'sec-fetch-dest') !== null;

/** A connection that ended, as a socket here tells it: Chromium's `ERR_CONNECTION_RESET` and `_CLOSED`. */
const ENDED = new Set(['ECONNRESET', 'EPIPE']);

/**
 * The used connections one request can lose, then a new one: rifty's limit, by Chromium's connections to a host.
 * Chromium sends again up to 50 times, where other requests give theirs back meanwhile.
 */
const CONNECTIONS = 6;

type To = { readonly host: string; readonly port: number; readonly rejectUnauthorized?: boolean };
type Ask = (options: object) => ClientRequest;

export async function askTls(
  to: To,
  request: PortRequest,
  agent: HttpsAgent,
  ask: Ask,
): Promise<PortAnswer> {
  const { client, response } = open(to, request, agent, ask);
  const sent = (async () => {
    const reader = request.body?.getReader();
    for (let part = await reader?.read(); part && !part.done; part = await reader?.read())
      if (!client.write(part.value) && !client.destroyed)
        await new Promise<void>((resolve) => {
          for (const event of ['drain', 'close']) client.once(event, () => resolve());
        });
    client.end();
  })();
  sent.catch(() => client.destroy());
  return answered(await response, request.method);
}

/**
 * A page's, asked as Chromium does: on a connection used before that ends without a byte of the answer it
 * goes again, a `POST` too. A server lets an idle connection go as a request comes. Where Chromium does
 * otherwise: `docs/backlog/net/preview-resend-rare-ends.md`.
 */
export async function askTlsForPage(
  to: To,
  request: PortRequest,
  agent: HttpsAgent,
  ask: Ask,
): Promise<PortAnswer> {
  // A page's upload is whole before it goes out (`cross-realm/preview-port.ts`): it can go again.
  const body = request.body && new Uint8Array(await new Response(request.body).arrayBuffer());
  for (let resent = 0; ; resent += 1) {
    // The pool has as many as were busy at once, and other requests give theirs back: then one of its own.
    const from = resent < CONNECTIONS ? agent : ofOneRequest();
    const { client, response } = open(to, request, from, ask);
    let heard = false;
    client.once('socket', ((socket: { once(event: 'data', listener: () => void): void }) =>
      socket.once('data', () => {
        heard = true;
      })) as never);
    if (body) client.end(body);
    else client.end();
    try {
      return answered(await response, request.method);
    } catch (error) {
      const ended = ENDED.has((error as { code?: string }).code ?? '');
      if (!ended || !client.reusedSocket || heard) throw error;
    }
  }
}

/** Its connection says keep-alive as the pool's do, and closes once let go: nothing else can use it. */
function ofOneRequest(): HttpsAgent {
  const agent = new HttpsAgent({ keepAlive: true });
  agent.on('free', () => agent.destroy());
  return agent;
}

function open(to: To, request: PortRequest, agent: HttpsAgent, ask: Ask) {
  const { pathname, search } = new URL(request.url);
  const headers = [...request.headers].flat();
  if (headerIn(request.headers, 'host') === null) headers.push('host', `${to.host}:${to.port}`);
  const { method, signal } = request;
  const client = ask({
    ...{ ...to, method, path: pathname + search, headers, agent, signal },
  });
  const response = new Promise<ClientResponse>((resolve, reject) => {
    client.on('response', resolve as never).on('error', reject as never);
  });
  return { client, response };
}

function answered(response: ClientResponse, method: string): PortAnswer {
  const { statusCode, statusMessage, rawHeaders } = response;
  const pairs: [string, string][] = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i] as string;
    if (!HOP.has(name.toLowerCase())) pairs.push([name, rawHeaders[i + 1] as string]);
  }
  const bare = method === 'HEAD' || [204, 205, 304].includes(statusCode as number);
  if (bare) response.resume();
  return {
    status: statusCode as number,
    statusText: statusMessage ?? '',
    headers: pairs,
    body: bare ? null : streamed(response),
  };
}

function streamed(response: ClientResponse): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      response.on('data', ((part: Uint8Array) => {
        controller.enqueue(part);
        if ((controller.desiredSize ?? 0) <= 0) response.pause();
      }) as never);
      response.on('end', () => controller.close());
      response.on('error', ((error: Error) => controller.error(error)) as never);
      response.pause();
    },
    pull: () => void response.resume(),
    cancel: () => void response.destroy(),
  });
}
