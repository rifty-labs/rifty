/**
 * A link with `download` (ADR-0690): the browser shows no Service Worker its request. So the page's
 * script asks for the file through a hidden frame, at the address it has here with the link's name
 * behind {@link PREVIEW_DOWNLOAD_MARK}, and the browser saves what is answered here.
 */
import { PREVIEW_DOWNLOAD_MARK } from '@riftydev/io';

/** The name the link gives, `''` for none; null: no such request. */
function downloadName({ mode, destination, url }: Request): string | null {
  const { hash } = new URL(url);
  if (mode !== 'navigate' || destination !== 'iframe' || !hash.startsWith(PREVIEW_DOWNLOAD_MARK))
    return null;
  return decodeURIComponent(hash.slice(PREVIEW_DOWNLOAD_MARK.length));
}

export const isDownload = (request: Request): boolean => downloadName(request) !== null;

/** The server's file name goes before the link's, even beside `inline`. */
function disposition(sent: string | null, name: string): string {
  const parameters = sent?.replace(/^[^;]*/, '') ?? '';
  if (name === '' || /;\s*filename\*?\s*=/i.test(parameters)) return `attachment${parameters}`;
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (mark) => `%${mark.charCodeAt(0).toString(16)}`,
  );
  return `attachment${parameters}; filename*=UTF-8''${encoded}`;
}

/** What makes the browser save `response`, or fail as it does with an error of the server. */
export function asDownload(request: Request, response: Response): Response {
  const name = downloadName(request);
  if (name === null) return response;
  const headers = new Headers(response.headers);
  const { status, statusText } = response;
  const location = headers.get('location');
  if (location !== null && status >= 300 && status < 400) {
    // To an address without a fragment of its own the browser takes the mark along.
    if (!location.includes('#')) return response;
    headers.set(
      'location',
      location.replace(/#.*/s, () => new URL(request.url).hash),
    );
    return new Response(null, { status, statusText, headers });
  }
  headers.set('content-disposition', disposition(headers.get('content-disposition'), name));
  if (response.ok && status !== 204 && status !== 205)
    return new Response(response.body, { status, statusText, headers });
  response.body?.cancel().catch(() => {});
  // Saved is only a 200.
  const failed = new ReadableStream({
    start: (controller) => controller.error(new Error(`the server answered ${status}`)),
  });
  return new Response(failed, { headers });
}
