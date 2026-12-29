/**
 * A server of the project names itself and its neighbours by their localhost address; the browser is
 * at the preview. So a redirect to a port the project listens on goes to that port's address here.
 * Only on the way to the browser: a client inside the project reads the header as it was sent.
 */
import { PREVIEW_LOCALHOST_MARK, isLoopbackUrl } from '@riftydev/io';

export const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * A header's UTF-8, escaped as Chromium does it. Here each of its bytes is a character: a URL parser
 * takes them for Latin-1, and so does Chromium in an answer of a service worker.
 */
export const escapeBytes = (header: string): string =>
  header.replace(/[^\0-\x7f]/g, (byte) => `%${byte.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The address of `path` of `port` in the preview, up to the path; null: leave the answer as sent.
 * `relative`: the server named a path of its own, no host.
 */
export type PreviewAddressOf = (port: number, path: string, relative: boolean) => string | null;

/**
 * @param url what was asked, as the server saw it
 * @param listens does the project that answered listen on this port, with TLS if `tls`
 */
export async function redirectIntoPreview(
  response: Response,
  url: string,
  listens: (port: number, tls: boolean) => Promise<boolean>,
  addressOf: PreviewAddressOf,
): Promise<Response> {
  const location = escapeBytes(response.headers.get('location') ?? '');
  if (!location || !REDIRECTS.has(response.status)) return response;
  let target: URL;
  try {
    target = new URL(location, url); // no `URL.canParse` in Chromium 108
  } catch {
    return response;
  }
  const tls = target.protocol === 'https:';
  const port = Number(target.port || (tls ? 443 : 80));
  if (!isLoopbackUrl(target) || !(await listens(port, tls))) return response;
  const relative = !/^(https?:)?[\\/]{2}/i.test(location);
  const address = addressOf(port, target.pathname, relative);
  // From `href`: `search` and `hash` do not tell an empty one from none.
  if (address !== null)
    response.headers.set('location', address + target.href.slice(target.href.indexOf('/', 8)));
  return response;
}

/**
 * What a page's own navigation to a localhost address asks for (`PREVIEW_LOCALHOST_MARK`): it goes as a
 * redirect there of its server. Anybody can write such a URL, so it leads nowhere else.
 */
export function askedRedirect({ search }: URL, path: string): Response | null {
  if (path !== '/' || !search.startsWith(PREVIEW_LOCALHOST_MARK)) return null;
  try {
    const target = new URL(decodeURIComponent(search.slice(PREVIEW_LOCALHOST_MARK.length)));
    if (!isLoopbackUrl(target)) return null;
    return new Response(null, { status: 307, headers: { location: target.href } });
  } catch {
    return null;
  }
}
