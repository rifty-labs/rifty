/**
 * SW-side routing for a matched `/preview/<port>/*` fetch. Asks the
 * {@link PreviewOwnerBinding} for the realm owning the registered process,
 * gates on the ready handshake, and forwards the serialised request to that
 * owner over a fresh `MessageChannel`.
 *
 * Separate module so `preview-bridge.ts` stays under the ADR-0024 file-size budget.
 *
 * ADR-0031 — the default binding's resolver
 * ({@link FirstWindowOwnerResolver}, wrapped by
 * {@link FirstWindowOwnerBinding}) prefers `event.resultingClientId` then
 * `event.clientId`. The legacy "first controlled window" path is a defensive
 * fallback for navigation-preload edge cases (and tests simulating fetches
 * without an owning client); each fallback warns once via `console.warn` so
 * misroutes are visible in production.
 */

import { PREVIEW_TRANSPORT_ERROR_HEADER, synthesizePreviewUrl } from '@riftydev/io';
import { downloadUrl } from './preview-download.ts';
import type { PreviewOwnerBinding, ReadinessSignal } from './preview-owner-binding.ts';
import { type PreviewAddressOf, askedRedirect, redirectIntoPreview } from './preview-redirect.ts';
import {
  SW_ERROR_PROTOCOL_VERSION_MISMATCH,
  SW_FRAME_VERSION,
  SW_PREVIEW_REQUEST,
  SW_ROUTING_VERSION,
  type SerializedRequest,
  type SerializedResponse,
  type SwProtocolVersionMismatchError,
} from './protocol.ts';

// Error responses need the same CORP+COEP as the success path
// (route-preview.ts ~118-127) or the iframe blocks them under page COEP
// credentialless (D-001). 503/502 honesty: a foreign tab sees the page, not
// ERR_BLOCKED_BY_RESPONSE.
function previewErrorResponse(body: string, status: number, transportErrorToken: string): Response {
  const headers = new Headers();
  headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  headers.set(PREVIEW_TRANSPORT_ERROR_HEADER, transportErrorToken);
  return new Response(body, { status, headers });
}

/**
 * An `EventSource` connects again after a lost connection, not after a broken answer of a service
 * worker (Chromium: canceled) or one that is no event stream. So a server that is gone is a failed
 * connection, and one that goes ends its stream. A GET `fetch` that asks for both as an `EventSource`
 * does cannot be told from it here; another method can (C04).
 */
export function forEventSource(request: Request, answer: Response, token: string): Response {
  if (request.headers.get('accept') !== 'text/event-stream' || request.cache !== 'no-store')
    return answer;
  if (answer.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER) === token) return Response.error();
  const type = answer.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  const events = type === 'text/event-stream' && request.method === 'GET';
  const reader = events ? answer.body?.getReader() : undefined;
  if (reader === undefined) return answer;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (done || value === undefined) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, answer);
}

/**
 * `address`: the loopback URL the page asked, which its server is told as it is (`Host`); `referrer`, the page's
 * where the browser dropped it.
 */
export interface PreviewMatch {
  readonly port: number;
  readonly path: string;
  readonly address?: string;
  readonly referrer?: string | undefined;
}

/**
 * Forward a matched preview fetch to the owning client and translate the
 * reply back into a {@link Response}. Returns 503 when the owner cannot be
 * resolved, the handshake times out, the client posts a mismatched protocol
 * version, the owner is detected gone mid-wait, or the main thread replies
 * with a `PROTOCOL_VERSION_MISMATCH` error frame.
 *
 * `readiness` is the live signal from `binding.subscribeReadiness(scope)` — owned by
 * `createPreviewInterceptor` and shared across every in-flight fetch it handles.
 * `addressOf` is where a redirect to a port of the same owner leads.
 */
export async function routePreview(
  scope: ServiceWorkerGlobalScope,
  request: Request,
  match: PreviewMatch,
  readiness: ReadinessSignal,
  timeoutMs: number,
  clientId: string | null,
  binding: PreviewOwnerBinding,
  transportErrorToken: string,
  addressOf: PreviewAddressOf,
  from: number | undefined,
  credentials: RequestCredentials,
): Promise<Response> {
  const client = await binding.resolveOwner(scope, request, clientId, match.port);
  if (!client) {
    return previewErrorResponse(
      `No client to serve preview port ${match.port}`,
      503,
      transportErrorToken,
    );
  }
  if (readiness.isMismatched(client.id)) {
    return previewErrorResponse('protocol version mismatch', 503, transportErrorToken);
  }
  const outcome = await readiness.waitForReady(client.id, timeoutMs);
  if (outcome === 'mismatch') {
    return previewErrorResponse('protocol version mismatch', 503, transportErrorToken);
  }
  if (outcome === 'gone') {
    return previewErrorResponse(
      `preview owner ${client.id} departed before handshake`,
      503,
      transportErrorToken,
    );
  }
  if (outcome === 'timeout') {
    if (readiness.isMismatched(client.id)) {
      return previewErrorResponse('protocol version mismatch', 503, transportErrorToken);
    }
    return previewErrorResponse(
      `preview-bridge not ready within ${timeoutMs}ms`,
      503,
      transportErrorToken,
    );
  }

  const ownUrl = new URL(request.url);
  const post = (request: SerializedRequest, reply: MessagePort): void =>
    client.postMessage(
      {
        type: SW_PREVIEW_REQUEST,
        requestId: readiness.nextRequestId(),
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
        request,
      },
      [reply],
    );
  /** The server of a port answers it for its program: 204, or 502. */
  const hasTls = (port: number): Promise<boolean> =>
    new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = ({ data }) => resolve(data.status === 204);
      const url = `https://localhost:${port}/`;
      post({ port, url, method: 'HEAD', headers: {}, body: null }, port2);
    });
  const asked = askedRedirect(ownUrl, match.path);
  const intoPreview = (response: Response, url: string): Promise<Response> =>
    redirectIntoPreview(
      response,
      url,
      async (port, tls) =>
        (port === match.port ||
          ((await binding.ownsTogether?.(scope, client.id, match.port, port)) ?? false)) &&
        // What a page of a site with TLS asks for may have the site's scheme.
        (!tls || (asked !== null && ownUrl.protocol === 'https:') || hasTls(port)),
      addressOf,
    );
  if (asked) return intoPreview(asked, synthesizePreviewUrl('/', match.port));

  const channel = new MessageChannel();
  const bodyBytes =
    request.method === 'GET' || request.method === 'HEAD'
      ? null
      : new Uint8Array(await request.arrayBuffer());
  const file = downloadUrl(request);
  const sent = new Headers(request.headers);
  // The frame that asks for a file sends a document's.
  if (file) for (const name of ['accept', 'upgrade-insecure-requests']) sent.delete(name);
  const headers = Object.fromEntries(sent);
  // fetch Request headers never expose content-length (the network layer adds
  // it on the wire); re-derive it from the drained bytes so worker-side body
  // parsers (express.json's typeis.hasBody) see a Node-shaped POST.
  if (bodyBytes && !('content-length' in headers) && !('transfer-encoding' in headers)) {
    headers['content-length'] = String(bodyBytes.byteLength);
  }
  // URL synthesis via `synthesizePreviewUrl` (ADR-0036); contract shape pinned
  // by `SW_ROUTING_VERSION` (ADR-0040) — bumping it changes the addressing
  // scheme on both peers in lockstep.
  const serialised: SerializedRequest = {
    port: match.port,
    url:
      match.address ?? `${synthesizePreviewUrl(match.path, match.port)}${(file ?? ownUrl).search}`,
    method: request.method,
    headers,
    body: bodyBytes,
    browser: {
      mode: request.mode,
      destination: file ? '' : request.destination,
      from,
      referrer: match.referrer ?? request.referrer,
      policy: request.referrerPolicy,
      credentials,
    },
  };

  const response = await new Promise<Response>((resolve) => {
    channel.port1.onmessage = (e): void => {
      const data = e.data as
        | SerializedResponse
        | { error: string | SwProtocolVersionMismatchError };
      if ('error' in data) {
        const err = data.error;
        if (typeof err === 'object' && err.kind === SW_ERROR_PROTOCOL_VERSION_MISMATCH) {
          // Drift detected by the page-side peer; SW only carries it as a 503.
          // Log the `(expected, got)` pair so the bump shows in DevTools
          // without inspecting the body.
          console.error('[rifty/service-worker] preview reply protocol mismatch', {
            expected: err.expected,
            got: err.got,
          });
          resolve(previewErrorResponse(err.message, 503, transportErrorToken));
          return;
        }
        resolve(
          previewErrorResponse(
            typeof err === 'string' ? err : err.message,
            502,
            transportErrorToken,
          ),
        );
        return;
      }
      const headers = new Headers(data.headers);
      // Authoritative transport provenance: stamp the per-SW-instance nonce ONLY
      // when rifty's internal bridge/registry/SW synthesized a 502/503 frame.
      // Real upstream guest headers are left untouched.
      if (data.transportError !== undefined) {
        headers.set(PREVIEW_TRANSPORT_ERROR_HEADER, transportErrorToken);
      }
      // Page is cross-origin-isolated (COOP same-origin + COEP credentialless —
      // D-001); iframe-loaded preview responses need their own CORP + COEP or
      // the browser blocks them. Only set if absent so handler-supplied values win.
      if (!headers.has('Cross-Origin-Resource-Policy')) {
        headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
      }
      if (!headers.has('Cross-Origin-Embedder-Policy')) {
        headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
      }
      let body: BodyInit | null = null;
      const raw = data.body;
      if (raw instanceof ReadableStream) {
        body = raw;
      } else if (raw instanceof Uint8Array) {
        const copy = new ArrayBuffer(raw.byteLength);
        new Uint8Array(copy).set(raw);
        body = copy;
      } else if (raw != null) {
        // Defensive: plain ArrayBuffer. `data` is structured-cloned on the wire,
        // so an ArrayBuffer stays an ArrayBuffer.
        body = raw as ArrayBuffer;
      }
      resolve(new Response(body, { status: data.status, statusText: data.statusText, headers }));
    };
    post(serialised, channel.port2);
  });
  // At the address the page asked, the browser follows a redirect as its server sent it: here again.
  return match.address ? response : intoPreview(response, serialised.url);
}
