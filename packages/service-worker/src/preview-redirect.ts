/**
 * A server of the project names itself and its neighbours by their localhost address; the browser is
 * at the preview. So a redirect to a port the project listens on goes to that port's address here.
 * Only on the way to the browser: a client inside the project reads the header as it was sent.
 */
import { isLoopbackUrl } from '@riftydev/io';

export const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * The address of `path` of `port` in the preview, up to the path; null: leave the answer as sent.
 * `relative`: the server named a path of its own, no host.
 */
export type PreviewAddressOf = (port: number, path: string, relative: boolean) => string | null;

/**
 * @param url what was asked, as the server saw it
 * @param listens does the project that answered listen on this port
 */
export async function redirectIntoPreview(
  response: Response,
  url: string,
  listens: (port: number) => Promise<boolean>,
  addressOf: PreviewAddressOf,
): Promise<Response> {
  // Its bytes, as Chromium escapes them: a URL parser would take them for Latin-1.
  const location = response.headers
    .get('location')
    ?.replace(/[^\0-\x7f]/g, (byte) => `%${byte.charCodeAt(0).toString(16).toUpperCase()}`);
  if (!location || !REDIRECTS.has(response.status)) return response;
  let target: URL;
  try {
    target = new URL(location, url); // no `URL.canParse` in Chromium 108
  } catch {
    return response;
  }
  const port = Number(target.port || 80);
  if (!isLoopbackUrl(target) || !(await listens(port))) return response;
  const relative = !/^(http:)?[\\/]{2}/i.test(location);
  const address = addressOf(port, target.pathname, relative);
  // From `href`: `search` and `hash` do not tell an empty one from none.
  if (address !== null)
    response.headers.set('location', address + target.href.slice(target.href.indexOf('/', 7)));
  return response;
}
