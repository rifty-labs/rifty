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

function warnOfCsp(headers: Headers): void {
  const csp = headers.get('content-security-policy');
  if (csp === null || !cspBlocksInlineScript(csp)) return;
  // The CSP may allow more than this parse sees: the script goes in all the same.
  console.error(
    '[rifty/net] preview document CSP likely blocks the injected inline script — loopback WS in this page will fail, and the page sees the preview prefix in its address',
    { csp },
  );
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

/** The names Chromium takes for no name. */
const UNTYPED = /^[^/]*$|^(?:(?:unknown|application)\/unknown|\*\/\*)$/;
/**
 * How a body starts that Chromium shows as HTML when its type is not told: its own rule, measured on
 * 108 and 148, not the one of the MIME Sniffing Standard. `tests/fixtures/preview-untyped` holds it
 * to the browser of the day.
 */
const HTML_START =
  /^[\t-\r ]*<(?:!doctype html|!--|script|html|head|iframe|h1|div|font|table|style|title|[abp])/i;
/** So far in it looks for that. */
const LOOKED_AT = 512;
/**
 * Text as far as it goes: no byte that text has not, no start Chromium knows by itself: of its `kMagicNumbers`
 * (`net/base/mime_sniffer.cc`) those of such bytes, as `latin1` reads them (0x9a: `\u0161`), a `.` being any byte;
 * `tests/fixtures/preview-sniffed` holds them to the browser of the day. It waits for more of such a body, up
 * to `TOLD_AT` bytes or the end, and shows nothing of one from the network that broke before. Of one from a
 * service worker it shows what came, by chance (measured on 148: 42 of 200).
 */
const TEXT_SO_FAR =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the bytes of no text.
  /^(?![\t-\r ]*<\?xml|%PDF-|%!|GIF8[79]a|\xff\xd8\xff|BM|#!|>?From|[\s\S]RMF|I I|II\*|ID3|RIFF[\s\S]{4}WEBPVP|MZ|\xd7\xcd\xc6\u0161|\xef\xbb\xbf|\xfe\xff|\xff\xfe)[^\0-\x08\x0b\x0e-\x1a\x1c-\x1f]*$/;
const TOLD_AT = 1024;

/** Every `content-disposition` but `inline` and one that names no kind. */
const SAVED = /^\s*(?!inline\s*(?:;|$))[\w-]+\s*(?:;|$)/i;

/**
 * An answer as the preview's page gets it: with the page's script, if it is HTML. Without a type
 * (`type`) only a navigation shows it, and the start of its body tells what it is, as in the browser.
 * The head goes at once, HTML at its end, text once it is told, all else as it comes: the page can leave
 * it before.
 */
export function withPageScript(response: Response, type: string, ...script: PageScript): Response {
  const { status, statusText } = response;
  const headers = new Headers(response.headers);
  let untyped = UNTYPED.test(type);
  let asItComes = false;
  if (type !== 'text/html' && !untyped) return response;
  // A file is saved without the script.
  if (SAVED.test(headers.get('content-disposition') ?? '')) return response;
  if (untyped && /^nosniff$/i.test(headers.get('x-content-type-options') ?? '')) {
    // Chromium shows it as text from the network, and saves it from a service worker.
    headers.set('content-type', 'text/plain');
    asItComes = true;
  }
  // Taken off, `withoutCoding`; the length is not known before the end.
  headers.delete('content-encoding');
  headers.delete('content-length');
  const charset =
    /;\s*charset=["']?([^;"'\s]+)/i.exec(headers.get('content-type') ?? '')?.[1] ?? 'utf-8';
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let broken: { readonly err: unknown } | undefined;
  let start = '';
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (asItComes) {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
        return;
      }
      if (broken) {
        // In the page: no program runs there.
        await new Promise((resolve) => globalThis.setTimeout(resolve, SHOWN_MS));
        throw broken.err;
      }
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value as Uint8Array<ArrayBuffer>);
          if (!untyped) continue;
          start += new TextDecoder('latin1').decode(value.subarray(0, TOLD_AT));
          if (HTML_START.test(start.slice(0, LOOKED_AT))) untyped = false;
          else if (start.length >= TOLD_AT || !TEXT_SO_FAR.test(start)) {
            asItComes = true;
            break;
          }
        }
      } catch (err) {
        broken = { err };
        if (untyped || parts.length === 0) throw err;
      }
      const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
      if (untyped) controller.enqueue(bytes);
      else {
        warnOfCsp(headers);
        controller.enqueue(new Uint8Array(await withScript(bytes, charset, script).arrayBuffer()));
      }
      if (!broken && !asItComes) controller.close();
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, { status, statusText, headers });
}
