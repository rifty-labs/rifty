/**
 * A server of the project names itself and its neighbours by their localhost address; the browser is
 * at the preview. So a redirect to a port the project listens on goes to that port's address here.
 * Only on the way to the browser: a client inside the project reads the header as it was sent.
 */
import { isLoopbackUrl } from '@riftydev/io';

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * @param url what was asked, as the server saw it
 * @param listens does the project that answered listen on this port
 * @param addressOf the port's address in the preview with its origin, no slash at its end
 */
export async function redirectIntoPreview(
  response: Response,
  url: string,
  listens: (port: number) => Promise<boolean>,
  addressOf: (port: number) => string,
): Promise<Response> {
  // Its bytes, as Chromium escapes them: a URL parser would take them for Latin-1.
  const location = response.headers
    .get('location')
    ?.replace(/[^\0-\x7f]/g, (byte) => `%${byte.charCodeAt(0).toString(16).toUpperCase()}`);
  if (!location || !REDIRECTS.has(response.status) || !URL.canParse(location, url)) return response;
  const target = new URL(location, url);
  const port = Number(target.port || 80);
  if (isLoopbackUrl(target) && (await listens(port)))
    response.headers.set(
      'location',
      `${addressOf(port)}${target.pathname}${target.search}${target.hash}`,
    );
  return response;
}
