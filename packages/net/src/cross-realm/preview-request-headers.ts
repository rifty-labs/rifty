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
  /** The host the page named: a loopback address of its project may be another than `localhost`. */
  readonly host?: string | undefined;
}

const FULL_ACROSS = ['unsafe-url', 'no-referrer-when-downgrade'];

export function browserHeaders(
  port: number,
  method: string,
  sent: string | undefined,
  { mode, destination, from, referrer, policy, host = 'localhost' }: PreviewRequestFacts,
  prefix: string,
  site = globalThis.location?.origin,
): Record<string, string> {
  // `127.0.0.1` is another site than `localhost`. `0.0.0.0`, `[::]` and the mapped addresses are no trustworthy
  // origin: Chromium tells them no `Sec-Fetch-*`.
  const named = host === 'localhost';
  const trustworthy = named || /^(localhost\.|\[::1\]|127\..*)$/.test(host);
  const headers: Record<string, string> = !trustworthy
    ? {}
    : {
        'sec-fetch-site':
          from === undefined
            ? 'none'
            : !named
              ? 'cross-site'
              : from === port
                ? 'same-origin'
                : 'same-site',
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
  const across = from !== port || !named;
  const source = referrer ? new URL(referrer) : undefined;
  if (source && source.origin !== site) {
    // A style sheet or a module of another origin asks: its address, which the browser cut by its policy.
    headers.referer = source.href;
  } else if (source && !(across && policy === 'same-origin')) {
    const { pathname, search } = source;
    const root = buildPreviewPath(from, prefix);
    const path = `${pathname}/`.startsWith(root)
      ? pathname.slice(root.length - 1) || '/'
      : pathname;
    const bare = across
      ? !FULL_ACROSS.includes(policy ?? '')
      : /^(strict-)?origin$/.test(policy ?? '');
    headers.referer = own + (bare ? '/' : path + search);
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
