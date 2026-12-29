/**
 * A request to an `https.Server` of the project made as an exchange (ADR-0739): a TLS client asks for it.
 * For a page that is one in the server's process, for a program's `fetch` one in its own.
 */
import type { ClientRequest, ClientResponse } from './http/client.ts';
import type { HttpsAgent } from './https-agent.ts';
import { type PortAnswer, type PortRequest, headerIn } from './port-exchange.ts';

/** Of the connection between that client and the server, not of the page's. */
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding']);

/** Only a page's says what it is for; Node's own `fetch` does not. */
export const isPageRequest = ({ target, headers }: PortRequest): boolean =>
  target === undefined && headerIn(headers, 'sec-fetch-dest') !== null;

export async function askTls(
  to: { readonly host: string; readonly port: number; readonly rejectUnauthorized?: boolean },
  request: PortRequest,
  agent: HttpsAgent,
  ask: (options: object) => ClientRequest,
): Promise<PortAnswer> {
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
  const response = await answer;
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
