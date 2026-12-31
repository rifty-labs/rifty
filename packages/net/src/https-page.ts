/**
 * A request to an `https.Server` of the project made as an exchange (ADR-0739): a TLS client asks for it.
 * For a page that is one in the server's process, for a program's `fetch` one in its own.
 */
import { Response } from '@riftydev/io/internal/web-classes';
import type { ClientRequest, ClientResponse } from './http/client.ts';
import type { HttpsAgent } from './https-agent.ts';
import { type PortAnswer, type PortRequest, headerIn } from './port-exchange.ts';

/** Of the connection between that client and the server, not of the page's. */
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding']);

/** Only a page's says what it is for; Node's own `fetch` does not. */
export const isPageRequest = ({ target, headers }: PortRequest): boolean =>
  target === undefined && headerIn(headers, 'sec-fetch-dest') !== null;

/** Chromium's errors of a connection that ends, `ShouldResendRequest`'s (`http_network_transaction.cc`). */
const ENDED = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED', 'ENOTCONN']);

type To = { readonly host: string; readonly port: number; readonly rejectUnauthorized?: boolean };

/**
 * `page`: asked as Chromium does. A request on a connection used before that ends without a byte of the
 * answer goes again, on the next one or a new one: a server lets an idle connection go as it comes.
 */
export async function askTls(
  to: To,
  request: PortRequest,
  agent: HttpsAgent,
  ask: (options: object) => ClientRequest,
  page = false,
): Promise<PortAnswer> {
  if (!page) return (await askOnce(to, request, agent, ask, false)) as PortAnswer;
  // A page's upload is whole before it goes out (`cross-realm/preview-port.ts`): it can go again.
  const bytes = request.body && new Uint8Array(await new Response(request.body).arrayBuffer());
  const { url, method, headers, signal } = request;
  for (;;) {
    const body = bytes && new Response(bytes).body;
    const answer = await askOnce(to, { url, method, headers, signal, body }, agent, ask, true);
    // Each time on another connection of the pool, until a new one: none is used twice.
    if (answer) return answer;
  }
}

/** `undefined`: `again`, and its connection used before ended without a byte of the answer. */
async function askOnce(
  to: To,
  request: PortRequest,
  agent: HttpsAgent,
  ask: (options: object) => ClientRequest,
  again: boolean,
): Promise<PortAnswer | undefined> {
  const { pathname, search } = new URL(request.url);
  const headers = [...request.headers].flat();
  if (headerIn(request.headers, 'host') === null) headers.push('host', `${to.host}:${to.port}`);
  const { method, signal } = request;
  const client = ask({
    ...{ ...to, method, path: pathname + search, headers, agent, signal },
  });
  const answer = new Promise<ClientResponse>((resolve, reject) => {
    client.on('response', resolve as never).on('error', reject as never);
  });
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
  if (!again) return answered(await answer, method);
  // The answer's first byte, Chromium's `has_received_headers` and its truncated head both.
  let heard = false;
  client.once('socket', ((socket: { once(event: 'data', listener: () => void): void }) =>
    socket.once('data', () => {
      heard = true;
    })) as never);
  const response = await answer.catch((error: { code?: unknown }) => {
    if (client.reusedSocket && !heard && !signal.aborted && ENDED.has(error?.code as string))
      return undefined;
    throw error;
  });
  return response && answered(response, method);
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
