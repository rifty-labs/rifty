/**
 * What Chromium adds to a request of a page on `http://localhost:<port>` (ADR-0702): the Service Worker
 * tells whose the request is, its own `Request` names the site instead. Fetch standard, "append a
 * request `Origin` header" and the referrer policies; between two ports of localhost nothing downgrades.
 */
import { buildPreviewPath } from '@riftydev/io';

export interface PreviewRequestFacts {
  readonly mode: string;
  readonly destination: string;
  /** The port of the page that asks; none: not a page of a program. */
  readonly from?: number | undefined;
  readonly referrer?: string | undefined;
  readonly policy?: string | undefined;
  readonly credentials?: string | undefined;
}

const FULL_ACROSS = ['unsafe-url', 'no-referrer-when-downgrade'];

export function browserHeaders(
  port: number,
  method: string,
  sent: string | undefined,
  { mode, destination, from, referrer, policy }: PreviewRequestFacts,
  prefix: string,
  site = globalThis.location?.origin,
): Record<string, string> {
  const headers: Record<string, string> = {
    'sec-fetch-site': from === port ? 'same-origin' : from === undefined ? 'none' : 'same-site',
    'sec-fetch-mode': mode,
    'sec-fetch-dest': destination || 'empty',
  };
  if (from === undefined) {
    // Another site's page says who it is; the host's frame is an address typed.
    const outside = Boolean(referrer) && new URL(referrer as string).origin !== site;
    if (outside) headers.referer = referrer as string;
    if (outside || sent !== undefined) headers['sec-fetch-site'] = 'cross-site';
    return headers;
  }
  const own = `http://localhost:${from}`;
  const across = from !== port;
  if (referrer && !(across && policy === 'same-origin')) {
    const { pathname, search } = new URL(referrer);
    const root = buildPreviewPath(from, prefix);
    const path = `${pathname}/`.startsWith(root)
      ? pathname.slice(root.length - 1) || '/'
      : pathname;
    headers.referer = own + (across && !FULL_ACROSS.includes(policy ?? '') ? '/' : path + search);
  }
  // `sent`: a form, a module, whatever an element asks for by CORS says it itself, `null` where its page
  // shows no referrer. A `fetch` has it from the network, below the Service Worker.
  // The policy `same-origin` hides a form's from another port, one site to this browser.
  const hidden = sent === 'null' || (across && mode === 'navigate' && policy === 'same-origin');
  const writes = method !== 'GET' && method !== 'HEAD';
  if (sent !== undefined || writes || (across && mode === 'cors'))
    headers.origin = hidden ? 'null' : own;
  return headers;
}
