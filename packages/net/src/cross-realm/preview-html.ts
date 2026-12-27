/** An HTML answer on its way to the preview's page: the page's script (ADR-0189, ADR-0690) goes into it. */
import { NotImplementedError } from '@riftydev/io';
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

/**
 * From what a page has of a broken document to the break: Chromium shows nothing of a service worker's
 * answer that fails right behind it (measured: 0 ms nothing, 50 ms all), and tells nobody when it has.
 */
const SHOWN_MS = 300;

type Reader = Pick<ReadableStreamDefaultReader<Uint8Array>, 'read' | 'cancel'>;

/**
 * Decodes as Chromium does a body cut short: what there is of it. `DecompressionStream` fails there and
 * drops what nobody took yet, so its end waits, behind an empty part, until all is taken.
 */
function decoded(body: Reader, format: 'gzip' | 'deflate'): Reader {
  let whole = false;
  const source = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await body.read();
        if (!done) controller.enqueue(value);
        else if (whole) controller.close();
        else {
          whole = true;
          controller.enqueue(new Uint8Array());
        }
      },
      cancel: (reason) => body.cancel(reason),
    },
    // Asked for more, the decoder has taken all before.
    { highWaterMark: 0 },
  );
  const out = source.pipeThrough<Uint8Array>(new DecompressionStream(format) as never).getReader();
  return {
    read: () =>
      out.read().catch((err: unknown) => {
        if (!whole) throw err;
        return { done: true, value: undefined };
      }),
    cancel: (reason) => out.cancel(reason),
  };
}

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

/**
 * A charset told in the body counts in the first 1024 bytes only: the script goes behind it. Not past a
 * script, which has to find ours, nor past a policy, which may forbid it.
 */
const CHARSET =
  /^(?:(?!<script|<!--|<meta\s[^>]*security-policy)[\s\S])*?<meta\s[^>]*charset[^>]*>/i;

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
  const text = new TextDecoder('latin1').decode(html.subarray(mark));
  const at = bridgeScriptPlace(text);
  if (at === null) return new Blob([html]);
  const told = CHARSET.exec(text.slice(0, 1024))?.[0].length ?? 0;
  const place = mark + Math.max(at, told);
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
/** It can still become one. */
const UNDECIDED = /^[\t-\r ]*(?:<[\s\S]{0,12})?$/;
const LOOKED_AT = 512;

/** Every `content-disposition` but `inline` and one that names no kind. */
const SAVED = /^\s*(?!inline\s*(?:;|$))[\w-]+\s*(?:;|$)/i;

/**
 * An answer as the preview's page gets it: with the page's script, if it is HTML. Without a type
 * (`type`) only a navigation shows it, and the start of its body tells what it is, as in the browser.
 * The head goes at once, HTML at its end, all else as it comes: the page can leave it before.
 */
export function withPageScript(
  response: Response,
  type: string,
  navigates: boolean,
  ...script: PageScript
): Response {
  const { status, statusText } = response;
  const headers = new Headers(response.headers);
  let untyped = navigates && UNTYPED.test(type);
  let asItComes = false;
  if (type !== 'text/html' && !untyped) return response;
  // A file is saved as it was sent.
  if (SAVED.test(headers.get('content-disposition') ?? '')) return response;
  if (untyped && /^nosniff$/i.test(headers.get('x-content-type-options') ?? '')) {
    // Chromium shows it as text from the network, and saves it from a service worker.
    headers.set('content-type', 'text/plain');
    asItComes = true;
  }
  // A page's accept-encoding was dropped: a coded html body is an unconditional compressor's.
  const format = htmlDecodeFormat(headers);
  if (format === undefined) {
    // Without the script its loopback WebSocket would strand, and Chromium saves what it cannot read.
    const feature = 'net.preview.ws-bridge-content-encoding';
    console.error('[rifty/net] preview cannot decode an answer', { feature });
    throw new NotImplementedError(
      feature,
      `${type || 'an answer without a content-type'} with content-encoding "${headers.get('content-encoding')}": the preview decodes only gzip and deflate`,
    );
  }
  headers.delete('content-encoding');
  // Not known before the end.
  headers.delete('content-length');
  const charset =
    /;\s*charset=["']?([^;"'\s]+)/i.exec(headers.get('content-type') ?? '')?.[1] ?? 'utf-8';
  const sent = (response.body as ReadableStream<Uint8Array>).getReader();
  const reader = format === null ? sent : decoded(sent, format);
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
        await new Promise((resolve) => setTimeout(resolve, SHOWN_MS));
        throw broken.err;
      }
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value as Uint8Array<ArrayBuffer>);
          if (!untyped) continue;
          start = (start + new TextDecoder('latin1').decode(value.subarray(0, LOOKED_AT))).slice(
            0,
            LOOKED_AT,
          );
          if (HTML_START.test(start)) untyped = false;
          else if (start.length === LOOKED_AT || !UNDECIDED.test(start)) {
            asItComes = true;
            break;
          }
        }
      } catch (err) {
        broken = { err };
        if (parts.length === 0) throw err;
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
