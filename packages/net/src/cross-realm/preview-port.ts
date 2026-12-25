/**
 * Page→Worker preview dispatch over BroadcastChannel (ADR-0043/0048).
 * Preview prefix is HTTP routing metadata; run scope independently selects
 * the owning responder (ADR-0409). M12 replaces this transport with
 * MessagePorts and pull-based backpressure (ADR-0017).
 *
 * Scope today (ADR-0048):
 *  - Streaming responses: the worker drains `response.body` and posts ordered
 *    `reply-stream-{start,chunk,end,error}` frames; the page reassembles them.
 *    This is a worker-side memory + latency win — the page still accumulates
 *    and concatenates on `end` (true end-to-end `ReadableStream` is M12,
 *    ADR-0017). The buffered `reply` frame is retained as the negotiated
 *    fallback for un-bumped peers and the null-body fast path.
 *  - Same-origin only; no cross-realm backpressure until M12.
 *
 * PREVIEW_PORT_FRAME_VERSION owns page↔Worker frames (ADR-0048/0040);
 * SW_FRAME_VERSION independently owns the SW↔page hop.
 */

import {
  DEFAULT_PREVIEW_PREFIX,
  NotImplementedError,
  type PreviewTransportErrorSource,
  decompressHost,
  hasPortTable,
  normalizePreviewPrefix,
  portOwner,
} from '@riftydev/io';
import { type PortHandler, kPreviewBridge } from '../port-registrations.ts';
import { channelNameFor, openHostBroadcastChannel } from '../ws/bridge.ts';
import * as exchanges from './answer-until-drained.ts';
import {
  type PreviewRequestBody,
  STREAM_DRAIN_TIMEOUT,
  bodyStreamFromChunks,
  createDrainDeadline,
  drainBodyWithDeadline,
  unboundedBodyError,
} from './frame-body.ts';
import { injectPreviewWebSocketBridge } from './preview-html-inject.ts';
import {
  getPreviewTransportError,
  markPreviewTransportError,
  plainPreviewResponse,
} from './preview-transport-error.ts';
import { LAST_FRAMES_MS, REALM, holdPort, holdRealm, portHolder } from './realm-life.ts';

/**
 * Version of the page↔worker preview-port wire-frame. Net-local — see the
 * module header. Bump when the {@link PreviewPortFrame} union changes shape in
 * a non-additive way. '1' = buffered request/reply only (pre-ADR-0048); '2' =
 * streaming `reply-stream-*` frames added.
 *
 * Negotiation: the page stamps this on every `request` frame. The worker reads
 * it PER REQUEST (never pins a channel) and only emits streaming frames when
 * the request declared `'2'`; a missing/older `v` gets the buffered `reply`.
 * The page validates the `v` on every `reply-stream-start` and resolves 503 on
 * mismatch.
 */
export const PREVIEW_PORT_FRAME_VERSION = '2';

/** Max bytes per `reply-stream-chunk` — bounds a single structured clone. */
const MAX_CHUNK_BYTES = 64 * 1024;
const DEFAULT_STREAM_DRAIN_TIMEOUT_MS = 30_000;

export interface PreviewPortScopeOptions {
  /**
   * Optional run-scoped discriminator. A page bridge only talks to worker
   * responders carrying the same scope, preventing stale same-port dev-server
   * workers from racing replies on the shared BroadcastChannel. Live loopback
   * ignores this; bind-claim owns port uniqueness.
   */
  readonly scope?: string;
}

/**
 * Synthetic URL used as the keyed input to {@link channelNameFor} for the
 * preview-port bridge. The dev-server port number is embedded so multiple
 * Real-Vite workers on the same page (future work) don't cross-talk.
 */
export function previewPortChannelUrl(port: number): string {
  return `ws://preview-port.local:${port}/__rfv`;
}

/**
 * Frame shape of every message on the preview-port channel. Discriminated
 * union on `type`. `requestId` matches replies to their originating `request`;
 * streaming replies additionally carry a monotonic `seq` (0-based, +1 per
 * chunk) so the receiver can detect frame loss.
 *
 * `v` is the {@link PREVIEW_PORT_FRAME_VERSION} the sender speaks. It is
 * required on the streaming members (the new contract) and present on
 * `request`/`reply`/`error` from a current sender; a missing `v` on those is
 * decoded as `'1'` (a pre-ADR-0048 peer). `headers` is a plain object because
 * `BroadcastChannel` structured-clones and `Headers` isn't cloneable
 * everywhere.
 */
export type PreviewPortFrame =
  | {
      readonly type: 'request';
      readonly v?: string;
      readonly requestId: string;
      readonly method: string;
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: PreviewRequestBody;
      // ADR-0180: a service-to-service client consumes chunks LIVE (pushes them
      // into its IncomingMessage as they arrive). When set, the server streams
      // all non-null bodies including SSE — no SSE refusal, no buffered-drain
      // deadline (those protect the page consumer, which buffers until end).
      readonly live?: boolean;
      /** The client's realm, whose lock is held (`realm-life.ts`). */
      readonly realm?: string;
      // Run-scoped discriminator (origin/main): a page bridge only talks to
      // worker responders carrying the same scope — stale same-port dev-server
      // workers can't race replies on the shared channel.
      readonly scope?: string;
      /** HTTP injection metadata; omitted by old/live callers → `/preview/`. */
      readonly previewPrefix?: string;
    }
  | {
      readonly type: 'cancel'; // The client left: the request's connection ends.
      readonly requestId: string;
    }
  | {
      // ADR-0180: ownership probe. A realm receiving a `request` for a port it
      // OWNS emits this IMMEDIATELY (before running the handler), so the client
      // separates "no realm owns the port" (→ ECONNREFUSED) from "slow handler".
      readonly type: 'accept';
      readonly v: string;
      readonly requestId: string;
    }
  | {
      // A client whose request nobody accepts asks the port's holder about it. One that got the
      // request accepts it first; the port's next holder says `unseen`.
      readonly type: 'probe' | 'unseen';
      readonly requestId: string;
    }
  | {
      // ADR-0186: cross-realm bind-claim. A realm broadcasts this at `listen(port)`
      // before registering; an existing owner replies `claim-deny`, a concurrent
      // claimant tie-breaks by `id` (lower wins). Additive (ADR-0031): a pre-0186
      // peer never sends/answers it, so it just never participates. `id` is a
      // per-claim, lexicographically-orderable unique string.
      readonly type: 'claim';
      readonly v: string;
      readonly port: number;
      readonly id: string;
    }
  | {
      // ADR-0186: the owner's (or a winning concurrent claimant's) refusal of a
      // `claim`, echoing the loser's `id` so only that claimant backs off.
      readonly type: 'claim-deny';
      readonly v: string;
      readonly port: number;
      readonly id: string;
    }
  | {
      readonly type: 'reply';
      readonly v?: string;
      readonly requestId: string;
      readonly status: number;
      readonly statusText: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: Uint8Array | null;
      readonly transportError?: PreviewTransportErrorSource;
    }
  | {
      readonly type: 'error';
      readonly v?: string;
      readonly requestId: string;
      readonly message: string;
    }
  | {
      readonly type: 'reply-stream-start';
      readonly v: string;
      readonly requestId: string;
      readonly status: number;
      readonly statusText: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly transportError?: PreviewTransportErrorSource;
    }
  | {
      readonly type: 'reply-stream-chunk';
      readonly v: string;
      readonly requestId: string;
      readonly seq: number;
      readonly data: Uint8Array;
    }
  | {
      readonly type: 'reply-stream-end';
      readonly v: string;
      readonly requestId: string;
      readonly seq: number;
    }
  | {
      readonly type: 'reply-stream-error';
      readonly v: string;
      readonly requestId: string;
      readonly seq: number;
      readonly message: string;
    };

function headersToObject(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  h.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

/** True when the response media type is `text/event-stream` (ignoring params). */
function isEventStream(headers: Headers): boolean {
  return mediaType(headers) === 'text/event-stream';
}

/** True when the response media type is `text/html` (ignoring params). */
function isHtml(headers: Headers): boolean {
  return mediaType(headers) === 'text/html';
}

function mediaType(headers: Headers): string | null {
  const ct = headers.get('content-type');
  if (ct === null) return null;
  return ct.split(';', 1)[0]?.trim().toLowerCase() ?? null;
}

/** `charset` parameter of the content-type header, lowercased; null if absent. */
function htmlCharset(headers: Headers): string | null {
  const ct = headers.get('content-type');
  if (ct === null) return null;
  const m = /;\s*charset=["']?([^;"']+)/i.exec(ct);
  return m?.[1] === undefined ? null : m[1].trim().toLowerCase();
}

/** META-declared charset in the document head (first 1024 chars, browser-like). */
function metaCharsetOf(text: string): string | null {
  const m = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(text.slice(0, 1024));
  return m?.[1] === undefined ? null : m[1].toLowerCase();
}

/**
 * True when the policy's governing script directive exists without
 * 'unsafe-inline' — conservative "likely blocks" (nonce/hash lists would allow
 * the PAGE's scripts but never this injected one).
 */
function cspBlocksInlineScript(csp: string): boolean {
  const directives = csp
    .split(';')
    .map((d) => d.trim().toLowerCase())
    .filter((d) => d.length > 0);
  const governing =
    directives.find((d) => d === 'script-src' || d.startsWith('script-src ')) ??
    directives.find((d) => d === 'default-src' || d.startsWith('default-src '));
  if (governing === undefined) return false;
  return !governing.includes("'unsafe-inline'");
}

/**
 * Body decode plan for the html injection: `null` — identity, inject as-is;
 * `'gzip' | 'deflate'` — decompress then inject; `undefined` — undecodable
 * (br/zstd/multi-coding), the caller refuses loud.
 */
function htmlDecodeFormat(headers: Headers): 'gzip' | 'deflate' | null | undefined {
  const encoding = headers.get('content-encoding');
  if (encoding === null) return null;
  const token = encoding.trim().toLowerCase();
  if (token === '' || token === 'identity') return null;
  if (token === 'gzip' || token === 'x-gzip') return 'gzip';
  if (token === 'deflate') return 'deflate';
  return undefined;
}

async function decompressBody(
  bytes: Uint8Array,
  format: 'gzip' | 'deflate',
  timeoutMs: number,
): Promise<Uint8Array> {
  return drainBodyWithDeadline(decompressHost(bytes, format), timeoutMs);
}

let counter = 0;
function nextRequestId(): string {
  // Counter resets per realm; random tail guards cross-realm collisions (old +
  // new page briefly sharing a channel name during reload). ADR-0048 §Risks.
  return `r${++counter}-${Math.random().toString(36).slice(2, 8)}`;
}

const withSource = (response: Response, source?: PreviewTransportErrorSource): Response =>
  source === undefined ? response : markPreviewTransportError(response, source);

/** The answer of a `reply` frame; its bytes are this realm's own copy already. */
function bufferedResponse(frame: PreviewPortFrame & { type: 'reply' }): Response {
  const { status, statusText, headers } = frame;
  return new Response(frame.body as BodyInit | null, { status, statusText, headers });
}

/**
 * Worker side. Open the bridge channel and serve every `request` frame through
 * `dispatch`. Per ADR-0048 the reply mode is chosen PER REQUEST from the
 * request's `v`: a `'2'` request with a non-null body streams; everything else
 * (missing/older `v`, or a null body) takes the buffered `reply` fast path.
 * This never pins the channel — the worker outlives page reloads, so a stale
 * pin would deliver streaming frames to a freshly-connected old page (a silent
 * wrong-answer, not just a hang).
 *
 * Returns an idempotent teardown function.
 */
export function serveCrossRealmPreview(
  port: number,
  dispatch: (request: Request) => Promise<Response>,
  opts: PreviewPortScopeOptions & { readonly streamDrainTimeoutMs?: number } = {},
): () => void {
  const channelName = channelNameFor(previewPortChannelUrl(port));
  const channel = openHostBroadcastChannel(channelName);
  const streamDrainTimeoutMs = opts.streamDrainTimeoutMs ?? DEFAULT_STREAM_DRAIN_TIMEOUT_MS;

  const answer = async (
    frame: PreviewPortFrame & { type: 'request' },
    exchange: exchanges.Client,
  ): Promise<void> => {
    const live = frame.live === true;
    if (
      !live &&
      (opts.scope !== undefined || frame.scope !== undefined) &&
      frame.scope !== opts.scope
    )
      return;
    const requestId = frame.requestId;
    const wantsStream = frame.v === PREVIEW_PORT_FRAME_VERSION;

    // ADR-0180 ownership signal: emitted BEFORE dispatch so a slow handler is
    // still recognised as the port owner at once (separates no-listener from
    // slow-app on the client). Harmlessly ignored by the page preview consumer.
    channel.postMessage({
      type: 'accept',
      v: PREVIEW_PORT_FRAME_VERSION,
      requestId,
    } satisfies PreviewPortFrame);

    const headers = Object.fromEntries(
      Object.entries(frame.headers).filter(([key]) => key !== 'accept-encoding'),
    );
    const requestInit: RequestInit = { method: frame.method, headers, signal: exchange.signal };
    if (frame.body !== null && frame.method !== 'GET' && frame.method !== 'HEAD') {
      requestInit.body = bodyStreamFromChunks(frame.body);
      (requestInit as RequestInit & { duplex?: 'half' }).duplex = 'half';
    }

    let response: Response;
    let previewPrefix: string;
    try {
      previewPrefix = normalizePreviewPrefix(
        frame.previewPrefix === undefined ? DEFAULT_PREVIEW_PREFIX : frame.previewPrefix,
      );
      response = await exchange.run(dispatch, new Request(frame.url, requestInit));
    } catch (err) {
      // Report on the legacy (version-unvalidated) `error` frame so even a
      // pre-ADR-0048 page understands it.
      channel.postMessage({
        type: 'error',
        requestId,
        message: err instanceof Error ? err.message : String(err),
      } satisfies PreviewPortFrame);
      return;
    }

    // Unbounded-body ceiling (ADR-0048): this hop is buffered-until-`end` — the page concats
    // chunks on `reply-stream-end` (true end-to-end `ReadableStream` is M12,
    // ADR-0017), and the buffered path below drains the body too. A known
    // unending media type is refused immediately; every other body is bounded by
    // `streamDrainTimeoutMs` so a chunked log tail / NDJSON feed fails loud
    // instead of keeping the page accumulator alive forever.
    // A buffering consumer (the page preview) would accumulate an unending SSE
    // body until `end` that never comes — refuse it loud. A `live` consumer
    // (ADR-0180 service-to-service) reads chunks as they arrive, so SSE streams
    // fine and is NOT refused.
    if (response.body !== null && isEventStream(response.headers) && !live) {
      const ceiling = new NotImplementedError(
        'net.preview.cross-realm-sse-drain',
        'text/event-stream needs true end-to-end streaming (M12, ADR-0017); the cross-realm preview bridge buffers until end',
      );
      console.error('[rifty/net] cross-realm preview refusing to drain SSE body', {
        feature: ceiling.feature,
      });
      channel.postMessage({
        type: 'error',
        requestId,
        message: ceiling.message,
      } satisfies PreviewPortFrame);
      return;
    }

    // ADR-0189: every text/html preview document gets the generic WebSocket
    // bridge script injected (buffered v1 — the body must be whole to rewrite,
    // so html always takes the buffered `reply`, which every peer decodes).
    // The request hop already strips accept-encoding, so a content-encoded
    // html body means an unconditional compressor: decodable codings
    // (gzip/deflate) are decompressed and re-served identity so the injection
    // still lands; anything else is refused LOUD — a silent uninjected pass
    // would strand the page's loopback WS with no cause in sight.
    if (response.body !== null && isHtml(response.headers)) {
      const refuse = (feature: string, hint: string): void => {
        const ceiling = new NotImplementedError(feature, hint);
        console.error('[rifty/net] cross-realm preview refusing html rewrite', {
          feature: ceiling.feature,
        });
        channel.postMessage({
          type: 'error',
          requestId,
          message: ceiling.message,
        } satisfies PreviewPortFrame);
      };
      const format = htmlDecodeFormat(response.headers);
      if (format === undefined) {
        refuse(
          'net.preview.ws-bridge-content-encoding',
          `text/html with content-encoding "${response.headers.get('content-encoding')}" cannot take the ADR-0189 ws-bridge injection (only gzip/deflate decode here)`,
        );
        return;
      }
      // Decode with the HEADER-declared charset (HTTP precedence) — a blind
      // utf-8 decode of a windows-1251 body would mojibake the rewrite. The
      // re-encode is ALWAYS utf-8 (TextEncoder has no other output), so a
      // non-utf8 source gets its content-type re-stamped below.
      const headerCharset = htmlCharset(response.headers);
      let decoder: TextDecoder;
      try {
        decoder = new TextDecoder(headerCharset ?? 'utf-8');
      } catch {
        refuse(
          'net.preview.ws-bridge-charset',
          `text/html charset "${headerCharset}" has no TextDecoder in this realm — the bridge injection cannot rewrite it`,
        );
        return;
      }
      let injected: Uint8Array;
      try {
        let raw = await drainBodyWithDeadline(response.body, streamDrainTimeoutMs);
        if (format !== null) raw = await decompressBody(raw, format, streamDrainTimeoutMs);
        const text = decoder.decode(raw);
        // No header charset → the browser would honour a META declaration; a
        // non-utf8 one means our utf-8 decode above was already wrong.
        const metaCharset = headerCharset === null ? metaCharsetOf(text) : null;
        if (metaCharset !== null && metaCharset !== 'utf-8' && metaCharset !== 'utf8') {
          refuse(
            'net.preview.ws-bridge-charset',
            `text/html meta-declares charset "${metaCharset}" without a header charset — the bridge injection cannot rewrite it faithfully`,
          );
          return;
        }
        injected = new TextEncoder().encode(injectPreviewWebSocketBridge(text, previewPrefix));
      } catch (err) {
        channel.postMessage({
          type: 'error',
          requestId,
          message: err instanceof Error ? err.message : String(err),
        } satisfies PreviewPortFrame);
        return;
      }
      const csp = response.headers.get('content-security-policy');
      if (csp !== null && cspBlocksInlineScript(csp)) {
        // Injection still ships (the CSP may allow more than this parse sees),
        // but a blocked bridge script = dead loopback WS with no other trace.
        console.error(
          '[rifty/net] preview document CSP likely blocks the injected WebSocket bridge inline script — loopback WS in this page will fail',
          { csp },
        );
      }
      const headers = Object.fromEntries(
        Object.entries(headersToObject(response.headers)).filter(
          ([key]) => key !== 'content-encoding',
        ),
      );
      if (headerCharset !== null && headerCharset !== 'utf-8' && headerCharset !== 'utf8') {
        headers['content-type'] = (headers['content-type'] ?? 'text/html').replace(
          /charset=[^;]+/i,
          'charset=utf-8',
        );
      }
      if (headers['content-length'] !== undefined) {
        headers['content-length'] = String(injected.byteLength);
      }
      const transportError = getPreviewTransportError(response);
      channel.postMessage({
        type: 'reply',
        v: PREVIEW_PORT_FRAME_VERSION,
        requestId,
        status: response.status,
        statusText: response.statusText,
        headers,
        body: injected,
        ...(transportError === undefined ? {} : { transportError }),
      } satisfies PreviewPortFrame);
      return;
    }

    const transportError = getPreviewTransportError(response);
    // Buffered path: null body, or a peer that didn't request streaming.
    if (!wantsStream || response.body === null) {
      let bodyBytes: Uint8Array | null;
      try {
        bodyBytes =
          response.body === null
            ? null
            : await drainBodyWithDeadline(response.body, streamDrainTimeoutMs);
      } catch (err) {
        channel.postMessage({
          type: 'error',
          requestId,
          message: err instanceof Error ? err.message : String(err),
        } satisfies PreviewPortFrame);
        return;
      }
      channel.postMessage({
        type: 'reply',
        v: PREVIEW_PORT_FRAME_VERSION,
        requestId,
        status: response.status,
        statusText: response.statusText,
        headers: headersToObject(response.headers),
        body: bodyBytes,
        ...(transportError === undefined ? {} : { transportError }),
      } satisfies PreviewPortFrame);
      return;
    }

    // Streaming path: start → ordered chunks (≤64 KiB) → end; error mid-stream
    // surfaces on `reply-stream-error` carrying the chunks-sent count.
    channel.postMessage({
      type: 'reply-stream-start',
      v: PREVIEW_PORT_FRAME_VERSION,
      requestId,
      status: response.status,
      statusText: response.statusText,
      headers: headersToObject(response.headers),
      ...(transportError === undefined ? {} : { transportError }),
    } satisfies PreviewPortFrame);

    const reader = response.body.getReader();
    // Live (service-to-service) consumers read chunks as they arrive, so there
    // is no buffered-until-end accumulator to bound — skip the drain deadline so
    // a long-lived SSE/NDJSON feed streams indefinitely (the client's own
    // no-progress timer reaps a dead peer).
    const deadline = live ? null : createDrainDeadline(streamDrainTimeoutMs);
    let seq = 0;
    try {
      for (;;) {
        const read = deadline
          ? await Promise.race([reader.read(), deadline.promise])
          : await reader.read();
        if (read === STREAM_DRAIN_TIMEOUT) {
          const ceiling = unboundedBodyError(streamDrainTimeoutMs);
          await reader.cancel(ceiling).catch(() => {});
          throw ceiling;
        }
        const { done, value } = read;
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        for (let off = 0; off < value.byteLength; off += MAX_CHUNK_BYTES) {
          // Exact copy: cloning a view sends its whole ArrayBuffer (a pooled Buffer: the slab).
          const end = Math.min(off + MAX_CHUNK_BYTES, value.byteLength);
          const part = new Uint8Array(value.subarray(off, end));
          channel.postMessage({
            type: 'reply-stream-chunk',
            v: PREVIEW_PORT_FRAME_VERSION,
            requestId,
            seq: seq++,
            data: part,
          } satisfies PreviewPortFrame);
        }
      }
      channel.postMessage({
        type: 'reply-stream-end',
        v: PREVIEW_PORT_FRAME_VERSION,
        requestId,
        seq,
      } satisfies PreviewPortFrame);
    } catch (err) {
      channel.postMessage({
        type: 'reply-stream-error',
        v: PREVIEW_PORT_FRAME_VERSION,
        requestId,
        seq,
        message: err instanceof Error ? err.message : String(err),
      } satisfies PreviewPortFrame);
    } finally {
      deadline?.clear();
      reader.releaseLock();
    }
  };

  const stop = exchanges.answerUntilDrained(channel, (data, out) => {
    const frame = data as PreviewPortFrame;
    if (frame.type === 'probe')
      channel.postMessage({
        type: 'unseen',
        requestId: frame.requestId,
      } satisfies PreviewPortFrame);
    if (frame.type !== 'request') return undefined;
    return exchanges.answerClient(channel, frame, (client) => answer(frame, client), out);
  });
  const release = holdPort(port);
  return () => {
    stop();
    release();
  };
}

/**
 * Page side. Returns a {@link PortHandler} that forwards each incoming
 * `Request` to whichever worker is serving the matching preview-port channel
 * and resolves with the reassembled `reply`. The handler exposes `.dispose()`
 * to close the channel and reject in-flight requests (including mid-stream
 * accumulators) with a `502`.
 *
 * Idle timeout (ADR-0048 D4): the per-request timer is a no-progress timer —
 * armed on dispatch and re-armed on every `reply-stream-{start,chunk}` — so a
 * live stream never trips it, but a worker that dies mid-stream (no `pagehide`
 * on a worker, per ADR-0046) is reaped after `timeoutMs` and its accumulator
 * freed. All terminal paths (end/error/seq-gap/timeout/dispose) clear the
 * single `pending` entry, so there is no separate accumulator map to leak.
 */
/** Decoded request fields for the {@link CrossRealmPortHandler.dispatchStruct} fast-path. */
export interface PreviewDispatchStruct {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: PreviewRequestBody;
}

export interface CrossRealmPortHandler extends PortHandler {
  dispose(): void;
  /**
   * ADR-0086. Send decoded fields in the same wire frame as `handler(Request)`,
   * skipping Request construction and body re-reading. Both paths drop GET/HEAD bodies.
   */
  dispatchStruct(req: PreviewDispatchStruct): Promise<Response>;
}

interface StreamAccumulator {
  status: number;
  statusText: string;
  headers: Readonly<Record<string, string>>;
  transportError?: PreviewTransportErrorSource;
  chunks: Uint8Array[];
  nextSeq: number;
}

interface Waiter {
  resolve(response: Response): void;
  timer: ReturnType<typeof setTimeout> | undefined;
  accum?: StreamAccumulator;
}

export function bridgeCrossRealmPreview(
  port: number,
  opts: PreviewPortScopeOptions & {
    readonly timeoutMs?: number;
    readonly previewPrefix?: string;
  } = {},
): CrossRealmPortHandler {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const scope = opts.scope;
  const previewPrefix = normalizePreviewPrefix(
    opts.previewPrefix === undefined ? DEFAULT_PREVIEW_PREFIX : opts.previewPrefix,
  );
  const channelName = channelNameFor(previewPortChannelUrl(port));
  const channel = openHostBroadcastChannel(channelName);
  const pending = new Map<string, Waiter>();

  const plain = (text: string, status: number): Response =>
    plainPreviewResponse(text, status, 'bridge');

  /** (Re)arm the no-progress idle timer for a request. */
  const arm = (requestId: string): void => {
    const w = pending.get(requestId);
    if (!w) return;
    clearTimeout(w.timer);
    w.timer = setTimeout(
      () => abandon(requestId, w, plain(`preview-port bridge timeout after ${timeoutMs}ms`, 502)),
      timeoutMs,
    );
  };

  /** Resolve + remove a waiter (clears its timer and accumulator together). */
  const settle = (requestId: string, w: Waiter, response: Response): void => {
    pending.delete(requestId);
    clearTimeout(w.timer);
    w.resolve(response);
  };

  const abandon = (requestId: string, w: Waiter, response: Response): void => {
    channel.postMessage({ type: 'cancel', requestId } satisfies PreviewPortFrame);
    settle(requestId, w, response);
  };

  const onMessage = (event: MessageEvent): void => {
    const frame = event.data as PreviewPortFrame;
    // `request` is inbound to the worker; `claim`/`claim-deny` are the bind-claim
    // protocol (ADR-0186) on the same channel — none is a reply this bridge awaits.
    if (frame.type === 'request' || frame.type === 'claim' || frame.type === 'claim-deny') return;
    const waiter = pending.get(frame.requestId);
    if (!waiter) return; // unknown/late frame, or another bridge instance's

    switch (frame.type) {
      case 'reply':
        settle(frame.requestId, waiter, withSource(bufferedResponse(frame), frame.transportError));
        return;
      case 'error':
        settle(frame.requestId, waiter, plain(frame.message, 502));
        return;
      case 'reply-stream-start': {
        if (frame.v !== PREVIEW_PORT_FRAME_VERSION) {
          console.error('[rifty/net] preview-port frame version mismatch', {
            expected: PREVIEW_PORT_FRAME_VERSION,
            got: frame.v,
          });
          abandon(frame.requestId, waiter, plain('preview-port frame version mismatch', 503));
          return;
        }
        waiter.accum = {
          status: frame.status,
          statusText: frame.statusText,
          headers: frame.headers,
          transportError: frame.transportError,
          chunks: [],
          nextSeq: 0,
        };
        arm(frame.requestId);
        return;
      }
      case 'reply-stream-chunk': {
        const accum = waiter.accum;
        if (!accum || frame.seq !== accum.nextSeq) {
          abandon(frame.requestId, waiter, plain('preview-port frame loss detected', 502));
          return;
        }
        // #22a: BroadcastChannel already structured-cloned frame.data into a
        // fresh page-realm-owned buffer (exclusive, read once here, never
        // mutated after), so the manual re-copy duplicated a buffer nobody
        // aliases. Push directly — the final concat honours byteLength either way.
        accum.chunks.push(frame.data);
        accum.nextSeq++;
        arm(frame.requestId);
        return;
      }
      case 'reply-stream-end': {
        const accum = waiter.accum;
        if (!accum || frame.seq !== accum.nextSeq) {
          abandon(frame.requestId, waiter, plain('preview-port frame loss detected', 502));
          return;
        }
        const total = accum.chunks.reduce((n, c) => n + c.byteLength, 0);
        const body = new Uint8Array(total);
        let off = 0;
        for (const c of accum.chunks) {
          body.set(c, off);
          off += c.byteLength;
        }
        const resp = new Response(total === 0 ? null : body, {
          status: accum.status,
          statusText: accum.statusText,
          headers: accum.headers,
        });
        settle(frame.requestId, waiter, withSource(resp, accum.transportError));
        return;
      }
      case 'reply-stream-error':
        settle(frame.requestId, waiter, plain(frame.message, 502));
        return;
    }
  };

  channel.addEventListener('message', onMessage as unknown as EventListener);

  let torn = false;

  // Post-frame-and-await core shared by both entrypoints (the public
  // `handler(Request)` path and the ADR-0086 `dispatchStruct` fast-path). Takes
  // already-decoded struct fields; GET/HEAD body MUST already be null.
  const post = (
    method: string,
    url: string,
    headers: Readonly<Record<string, string>>,
    bodyBytes: PreviewRequestBody,
  ): Promise<Response> => {
    const requestId = nextRequestId();
    const frame: PreviewPortFrame = {
      type: 'request',
      v: PREVIEW_PORT_FRAME_VERSION,
      requestId,
      method,
      url,
      headers,
      body: bodyBytes,
      ...(scope === undefined ? {} : { scope }),
      previewPrefix,
      realm: REALM,
    };
    return new Promise<Response>((resolve, reject) => {
      pending.set(requestId, { resolve, timer: undefined });
      arm(requestId);
      holdRealm().then(() => {
        if (pending.has(requestId)) channel.postMessage(frame);
      }, reject);
    });
  };

  const handler = (async (request: Request): Promise<Response> => {
    if (torn) return plain('preview-port bridge disposed', 502);
    const bodyBytes =
      request.method === 'GET' || request.method === 'HEAD'
        ? null
        : [new Uint8Array(await request.arrayBuffer())];
    return post(request.method, request.url, headersToObject(request.headers), bodyBytes);
  }) as CrossRealmPortHandler;

  Object.defineProperty(handler, kPreviewBridge, { value: true });
  handler.dispatchStruct = (req: PreviewDispatchStruct): Promise<Response> => {
    if (torn) return Promise.resolve(plain('preview-port bridge disposed', 502));
    // No Request rebuild, no arrayBuffer() drain — the caller already decoded.
    const bodyBytes = req.method === 'GET' || req.method === 'HEAD' ? null : req.body;
    return post(req.method, req.url, req.headers, bodyBytes);
  };

  handler.dispose = (): void => {
    if (torn) return;
    torn = true;
    for (const [requestId, waiter] of pending)
      abandon(requestId, waiter, plain('preview-port bridge disposed', 502));
    channel.removeEventListener('message', onMessage as unknown as EventListener);
    channel.close();
  };

  return handler;
}

/**
 * CLIENT side of cross-realm `http.request`/`get` loopback (ADR-0180), after a miss in the local
 * registry (D4). Posts a `request` frame declaring `live` consumption and resolves:
 *
 *  - the owning realm's `Response`. A streamed reply's body is a LIVE `ReadableStream` fed from
 *    `reply-stream-*` frames AS THEY ARRIVE; or
 *  - `null` when no realm held the port as it asked: `ECONNREFUSED`. Without a table of ports
 *    (ADR-0671) one that has just begun to listen may still accept within `probeTimeoutMs`.
 *
 * A realm that holds the port is waited for without a clock, as a connection in the kernel's
 * backlog is; if it gives the port up or dies before it accepts, the connection is reset.
 *
 * A caller that gives up (`opts.signal`, a cancelled body) cancels, and with it the
 * owner's connection ends. No cross-realm backpressure yet (M12, ADR-0017).
 */
export function dispatchCrossRealmLoopback(
  port: number,
  req: PreviewDispatchStruct,
  opts: {
    readonly probeTimeoutMs?: number;
    readonly idleTimeoutMs?: number;
    readonly signal?: AbortSignal;
    /** Who had the port as the caller connected; whoever has it now, if not given. */
    readonly owner?: number | undefined;
  } = {},
): Promise<Response | null> {
  const probeTimeoutMs = opts.probeTimeoutMs ?? 1000;
  const idleTimeoutMs = opts.idleTimeoutMs ?? 30_000;
  const channel = openHostBroadcastChannel(channelNameFor(previewPortChannelUrl(port)));
  let requestId = nextRequestId();
  const bodyBytes = req.method === 'GET' || req.method === 'HEAD' ? null : req.body;

  return new Promise<Response | null>((resolve, reject) => {
    let settled = false;
    let left = false; // Without the owner's whole answer.
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let nextSeq = 0;
    // The ownership probe; once accepted, the no-progress timer (re-armed per frame).
    let timer: ReturnType<typeof setTimeout> | undefined;
    let taken = false; // By the owner; or over.
    let owner = 0; // Who had the port as it asked.

    const teardown = (): void => {
      if (timer) clearTimeout(timer);
      taken = true;
      channel.removeEventListener('message', onMessage as unknown as EventListener);
      channel.close();
      opts.signal?.removeEventListener('abort', giveUp);
      if (!left) exchanges.cancelLate(opts.signal, channel.name, requestId);
    };
    const leave = (): void => {
      left = true;
      channel.postMessage({ type: 'cancel', requestId } satisfies PreviewPortFrame);
      teardown();
    };
    const giveUp = (): void => {
      reject(opts.signal?.reason);
      streamController?.error(opts.signal?.reason);
      leave();
    };
    const settleWith = (value: Response | null): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    // No-progress timer (ADR-0048 D4): re-armed on accept + every stream frame,
    // so a live stream never trips it, but a peer that dies after accepting is
    // reaped. Mid-stream death errors the open body; a stall before any reply
    // surfaces a 502 (owner accepted but produced nothing).
    const armIdle = (): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (streamController) {
          streamController.error(new Error('cross-realm loopback stream stalled'));
          streamController = null;
        } else if (!settled) {
          settleWith(plainPreviewResponse('cross-realm loopback accepted but no reply', 502));
        }
        leave();
      }, idleTimeoutMs);
    };

    const fail = (error: unknown): void => {
      if (taken) return;
      reject(error);
      leave();
    };
    const reset = (): void => fail(connectionReset());
    const ask = (): void => {
      timer = setTimeout(() => void probe().catch(fail), probeTimeoutMs);
    };
    // The port's holder tells who is there, not the clock: that one only asks. Its timer holds the
    // process until the owner accepts.
    const probe = async (): Promise<void> => {
      ask();
      await asked;
      const still = owner !== 0 && (await portHolder(port)) === owner;
      if (taken) return;
      if (still) {
        channel.postMessage({ type: 'probe', requestId } satisfies PreviewPortFrame);
      } else if (owner !== 0) {
        clearTimeout(timer);
        timer = setTimeout(reset, LAST_FRAMES_MS);
      } else {
        settleWith(null);
        leave();
      }
    };

    const onMessage = (event: MessageEvent): void => {
      const frame = event.data as PreviewPortFrame;
      // The outbound probe, and the bind-claim protocol (ADR-0186): not ours.
      if (frame.type === 'request' || frame.type === 'claim' || frame.type === 'claim-deny') return;
      if (frame.requestId !== requestId) return; // another request / bridge instance

      switch (frame.type) {
        case 'accept':
          // Owner confirmed — switch the probe timer to the no-progress idle timer.
          taken = true;
          armIdle();
          return;
        case 'unseen':
          if (taken) return; // It had heard the request: this is to a probe sent before `accept`.
          // The one place that sends a request again (ADR-0671): the run it went to still has the
          // port, by the table, and never heard it: it took the port a moment before.
          if (hasPortTable() && portOwner(port) === owner) {
            requestId = nextRequestId(); // It may say `unseen` to more probes of the first.
            channel.postMessage({ ...request, requestId } satisfies PreviewPortFrame);
          } else reset();
          return;
        case 'reply':
          settleWith(bufferedResponse(frame));
          teardown();
          return;
        case 'error':
          if (streamController) {
            streamController.error(new Error(frame.message));
            streamController = null;
          } else {
            settleWith(plainPreviewResponse(frame.message, 502));
          }
          teardown();
          return;
        case 'reply-stream-start': {
          if (frame.v !== PREVIEW_PORT_FRAME_VERSION) {
            settleWith(plainPreviewResponse('cross-realm loopback frame version mismatch', 503));
            leave();
            return;
          }
          nextSeq = 0;
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
            },
            cancel() {
              streamController = null;
              leave();
            },
          });
          armIdle();
          settleWith(
            new Response(stream, {
              status: frame.status,
              statusText: frame.statusText,
              headers: frame.headers,
            }),
          );
          return;
        }
        case 'reply-stream-chunk':
          if (!streamController || frame.seq !== nextSeq) {
            streamController?.error(new Error('cross-realm loopback frame loss detected'));
            streamController = null;
            leave();
            return;
          }
          streamController.enqueue(frame.data);
          nextSeq++;
          armIdle();
          return;
        case 'reply-stream-end':
          if (streamController && frame.seq === nextSeq) streamController.close();
          else streamController?.error(new Error('cross-realm loopback frame loss detected'));
          streamController = null;
          teardown();
          return;
        case 'reply-stream-error':
          streamController?.error(new Error(frame.message));
          streamController = null;
          teardown();
          return;
      }
    };

    channel.addEventListener('message', onMessage as unknown as EventListener);
    const request: PreviewPortFrame & { type: 'request' } = {
      type: 'request',
      v: PREVIEW_PORT_FRAME_VERSION,
      requestId,
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: bodyBytes,
      live: true,
      realm: REALM,
    };
    ask();
    const holder = holdRealm().then(() => portHolder(port)); // Read last: it may change.
    const asked = holder.then((held) => {
      owner = opts.owner ?? held;
      if (left) return;
      if (held !== owner) reset();
      else if (held !== 0 || !hasPortTable()) channel.postMessage(request);
      else {
        settleWith(null); // The table knows every server.
        leave();
      }
    });
    asked.catch(fail);
    if (opts.signal?.aborted) giveUp();
    else opts.signal?.addEventListener('abort', giveUp, { once: true });
  });
}

/** libuv's, of a connection its server never accepted. */
function connectionReset(): Error {
  const fields = { code: 'ECONNRESET', errno: -104, syscall: 'read' };
  return Object.assign(new Error('read ECONNRESET'), fields);
}
