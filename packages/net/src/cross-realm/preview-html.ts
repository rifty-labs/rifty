/** An HTML answer on its way to the preview's page: the page's script (ADR-0189, ADR-0690) goes into it. */
import { NotImplementedError } from '@riftydev/io';
import { injectPreviewWebSocketBridge } from './preview-html-inject.ts';

/** `charset` parameter of the content-type header, lowercased; null if absent. */
function htmlCharset(headers: Headers): string | null {
  const ct = headers.get('content-type');
  if (ct === null) return null;
  const m = /;\s*charset=["']?([^;"']+)/i.exec(ct);
  return m?.[1] === undefined ? null : m[1].trim().toLowerCase();
}

/** A browser looks for a META charset so far. */
const META_CHARS = 1024;

/** META-declared charset in the document head. */
function metaCharsetOf(text: string): string | null {
  const m = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(text.slice(0, META_CHARS));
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

/** The head goes at once, the body at its end: the page can leave it before. */
export async function withPageScript(
  response: Response,
  port: number,
  prefix: string,
): Promise<Response> {
  const headers = new Headers(response.headers);
  const { status, statusText } = response;
  const body = response.body as ReadableStream<Uint8Array>;
  let leave = (reason?: unknown): Promise<void> => body.cancel(reason);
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
    const reader = (
      format === null
        ? body
        : body.pipeThrough<Uint8Array>(new DecompressionStream(format) as never)
    ).getReader();
    leave = (reason) => reader.cancel(reason);
    let text = '';
    const more = async (): Promise<boolean> => {
      const { done, value } = await reader.read();
      text += decoder.decode(value, { stream: !done });
      return !done;
    };
    while (headerCharset === null && text.length < META_CHARS && (await more()));
    const metaCharset = headerCharset === null ? metaCharsetOf(text) : null;
    if (metaCharset !== null && metaCharset !== 'utf-8' && metaCharset !== 'utf8')
      refuse(
        'net.preview.ws-bridge-charset',
        `text/html meta-declares charset "${metaCharset}" without a header charset — the bridge injection cannot rewrite it faithfully`,
      );
    const csp = headers.get('content-security-policy');
    if (csp !== null && cspBlocksInlineScript(csp)) {
      // The CSP may allow more than this parse sees: the script goes in all the same.
      console.error(
        '[rifty/net] preview document CSP likely blocks the injected inline script — loopback WS in this page will fail, and the page sees the preview prefix in its address',
        { csp },
      );
    }
    headers.delete('content-encoding');
    if (headerCharset !== null && headerCharset !== 'utf-8' && headerCharset !== 'utf8')
      headers.set(
        'content-type',
        (headers.get('content-type') ?? '').replace(/charset=[^;]+/i, 'charset=utf-8'),
      );
    // Not known before the end.
    headers.delete('content-length');
    const injected = new ReadableStream<Uint8Array>({
      async pull(controller) {
        while (await more());
        controller.enqueue(
          new TextEncoder().encode(injectPreviewWebSocketBridge(text, port, prefix)),
        );
        controller.close();
      },
      cancel: leave,
    });
    return new Response(injected, { status, statusText, headers });
  } catch (err) {
    // The server's connection ends with an answer nobody reads.
    await leave().catch(() => {});
    throw err;
  }
}
