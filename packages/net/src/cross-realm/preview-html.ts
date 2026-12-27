/** An HTML answer on its way to the preview's page: the page's script (ADR-0189, ADR-0690) goes into it. */
import {
  bridgeScriptPlace,
  bridgeScriptTag,
  injectPreviewWebSocketBridge,
} from './preview-html-inject.ts';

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
 * From what a page has of a broken document to the break: Chromium shows nothing of a service worker's
 * answer that fails right behind it (measured: 0 ms nothing, 50 ms all), and tells nobody when it has.
 */
const SHOWN_MS = 300;

type PageScript = readonly [port: number, prefix: string];

/** How the browser reads the document, if by UTF-16: a mark wins over the header. */
function utf16(html: Uint8Array, charset: string): string | null {
  const [a, b, c] = html;
  if (a === 0xef && b === 0xbb && c === 0xbf) return null;
  if (a === 0xfe && b === 0xff) return 'utf-16be';
  if (a === 0xff && b === 0xfe) return 'utf-16le';
  try {
    // It has several names.
    const { encoding } = new TextDecoder(charset);
    return encoding.startsWith('utf-16') ? encoding : null;
  } catch {
    return null;
  }
}

/** The script is ASCII but for its comments, and goes between the bytes of the document, which keeps its charset. */
function withScript(html: Uint8Array<ArrayBuffer>, charset: string, script: PageScript): Blob {
  const wide = utf16(html, charset);
  if (wide)
    return new Blob([
      '\ufeff',
      injectPreviewWebSocketBridge(new TextDecoder(wide).decode(html), ...script),
    ]);
  const mark = html[0] === 0xef && html[1] === 0xbb && html[2] === 0xbf ? 3 : 0;
  // One character a byte.
  const at = bridgeScriptPlace(new TextDecoder('latin1').decode(html.subarray(mark)));
  if (at === null) return new Blob([html]);
  const place = mark + at;
  return new Blob([html.subarray(0, place), bridgeScriptTag(...script), html.subarray(place)]);
}

/** The head goes at once, the body at its end: the page can leave it before. */
export function withPageScript(response: Response, ...script: PageScript): Response {
  const headers = new Headers(response.headers);
  const { status, statusText } = response;
  const csp = headers.get('content-security-policy');
  if (csp !== null && cspBlocksInlineScript(csp)) {
    // The CSP may allow more than this parse sees: the script goes in all the same.
    console.error(
      '[rifty/net] preview document CSP likely blocks the injected inline script — loopback WS in this page will fail, and the page sees the preview prefix in its address',
      { csp },
    );
  }
  // Taken off, `withoutCoding`; the length is not known before the end.
  headers.delete('content-encoding');
  headers.delete('content-length');
  const charset =
    /;\s*charset=["']?([^;"'\s]+)/i.exec(headers.get('content-type') ?? '')?.[1] ?? 'utf-8';
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let broken: { readonly err: unknown } | undefined;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (broken) {
        await new Promise((resolve) => setTimeout(resolve, SHOWN_MS));
        throw broken.err;
      }
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value as Uint8Array<ArrayBuffer>);
        }
      } catch (err) {
        broken = { err };
        if (parts.length === 0) throw err;
      }
      const html = new Uint8Array(await new Blob(parts).arrayBuffer());
      controller.enqueue(new Uint8Array(await withScript(html, charset, script).arrayBuffer()));
      if (!broken) controller.close();
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, { status, statusText, headers });
}
