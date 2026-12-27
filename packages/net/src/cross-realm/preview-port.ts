/**
 * The page's client of a server in the project (ADR-0688): one exchange per request, as another process
 * has it, so a body streams both ways, a server busy or slow is waited for, and its death is told.
 * A `text/html` answer gets the page's script (ADR-0189, ADR-0690) and waits for its end.
 */
import {
  DEFAULT_PREVIEW_PREFIX,
  NotImplementedError,
  decompressHost,
  normalizePreviewPrefix,
} from '@riftydev/io';
import { type PortHandler, kPreviewBridge } from '../port-registrations.ts';
import { requestSiblingRealm } from './loopback.ts';
import { plainPreviewResponse } from './preview-transport-error.ts';

/** How often a request asks who holds its port. */
const PROBE_MS = 500;

/** Decoded request fields for {@link CrossRealmPortHandler.dispatchStruct}. */
export interface PreviewDispatchStruct {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array | null;
}

export interface CrossRealmPortHandler extends PortHandler {
  /** Takes no new request. One already asked goes on: its server may have closed the port alone. */
  dispose(): void;
  /** ADR-0086: as `handler(Request)`, without the Request. */
  dispatchStruct(req: PreviewDispatchStruct): Promise<Response>;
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

/** What the document cannot be rewritten for, by name: without the script its loopback WebSocket would strand. */
function refuse(feature: string, hint: string): never {
  const ceiling = new NotImplementedError(feature, hint);
  console.error('[rifty/net] preview refuses to rewrite html', { feature });
  throw ceiling;
}

/** What a page runs before its own scripts: no part of a project's start (ADR-0620). */
const pageScript = () => import('./preview-html-inject.ts');

async function withPageScript(response: Response, port: number, prefix: string): Promise<Response> {
  const headers = new Headers(response.headers);
  const { status, statusText } = response;
  let body = response.body as ReadableStream<Uint8Array>;
  try {
    // A page's accept-encoding was dropped: a coded html body is an unconditional compressor's.
    const format = htmlDecodeFormat(headers);
    if (format === undefined)
      refuse(
        'net.preview.ws-bridge-content-encoding',
        `text/html with content-encoding "${headers.get('content-encoding')}" cannot take the ADR-0189 ws-bridge injection (only gzip/deflate decode here)`,
      );
    // The header's charset wins over the document's. What goes out is utf-8, TextEncoder has no other.
    const headerCharset = htmlCharset(headers);
    let decoder: TextDecoder;
    try {
      decoder = new TextDecoder(headerCharset ?? 'utf-8');
    } catch {
      return refuse(
        'net.preview.ws-bridge-charset',
        `text/html charset "${headerCharset}" has no TextDecoder in this realm — the bridge injection cannot rewrite it`,
      );
    }
    if (format !== null)
      body = decompressHost(new Uint8Array(await new Response(body).arrayBuffer()), format);
    const text = decoder.decode(await new Response(body).arrayBuffer());
    const metaCharset = headerCharset === null ? metaCharsetOf(text) : null;
    if (metaCharset !== null && metaCharset !== 'utf-8' && metaCharset !== 'utf8')
      refuse(
        'net.preview.ws-bridge-charset',
        `text/html meta-declares charset "${metaCharset}" without a header charset — the bridge injection cannot rewrite it faithfully`,
      );
    const { injectPreviewWebSocketBridge } = await pageScript();
    const injected = new TextEncoder().encode(injectPreviewWebSocketBridge(text, port, prefix));
    const csp = headers.get('content-security-policy');
    if (csp !== null && cspBlocksInlineScript(csp)) {
      // The CSP may allow more than this parse sees: the script goes in all the same.
      console.error(
        '[rifty/net] preview document CSP likely blocks the injected WebSocket bridge inline script — loopback WS in this page will fail',
        { csp },
      );
    }
    headers.delete('content-encoding');
    if (headerCharset !== null && headerCharset !== 'utf-8' && headerCharset !== 'utf8')
      headers.set(
        'content-type',
        (headers.get('content-type') ?? '').replace(/charset=[^;]+/i, 'charset=utf-8'),
      );
    if (headers.has('content-length')) headers.set('content-length', String(injected.byteLength));
    return new Response(injected, { status, statusText, headers });
  } catch (err) {
    // The server's connection ends with an answer nobody reads.
    if (!body.locked) await body.cancel().catch(() => {});
    throw err;
  }
}

export function bridgeCrossRealmPreview(
  port: number,
  opts: { readonly previewPrefix?: string } = {},
): CrossRealmPortHandler {
  const prefix = normalizePreviewPrefix(opts.previewPrefix ?? DEFAULT_PREVIEW_PREFIX);
  let torn = false;
  // Asked for as the server listens; the first page that needs it waits, or asks again.
  pageScript().catch(() => {});

  const send = async (
    { url, method, body }: Omit<PreviewDispatchStruct, 'headers'>,
    headers: Iterable<[string, string]>,
    signal = new AbortController().signal,
  ): Promise<Response> => {
    if (torn) return plainPreviewResponse('preview-port bridge disposed', 502, 'bridge');
    const bytes = method === 'GET' || method === 'HEAD' ? null : body;
    try {
      const response = await requestSiblingRealm(
        port,
        {
          url,
          method,
          // The browser decodes no answer of a service worker.
          headers: [...headers].filter(([name]) => name !== 'accept-encoding'),
          body: bytes && new Response(bytes as BodyInit).body,
          signal,
        },
        PROBE_MS,
        new Error(`nothing listens on port ${port}`),
      );
      return response.body && mediaType(response.headers) === 'text/html'
        ? await withPageScript(response, port, prefix)
        : response;
    } catch (err) {
      return plainPreviewResponse(err instanceof Error ? err.message : String(err), 502, 'bridge');
    }
  };

  const handler = (async (request: Request): Promise<Response> => {
    const { url, method, headers, signal } = request;
    const body = request.body && new Uint8Array(await request.arrayBuffer());
    return send({ url, method, body }, headers, signal);
  }) as CrossRealmPortHandler;
  Object.defineProperty(handler, kPreviewBridge, { value: true });
  handler.dispatchStruct = (req) => send(req, Object.entries(req.headers));
  handler.dispose = (): void => {
    torn = true;
  };
  return handler;
}
