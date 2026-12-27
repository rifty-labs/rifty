/**
 * A link with `download` (ADR-0690): the browser shows no Service Worker its request. So the page's
 * script asks for the file through a hidden frame, and the browser saves what is answered here.
 */
import { PREVIEW_DOWNLOAD_MARK } from '@riftydev/io';
import { REDIRECTS, escapeBytes } from './preview-redirect.ts';

/** What to save, for a request of such a frame; null for any other. */
export function downloadUrl({ mode, destination, url }: Request): URL | null {
  const [named, path] = url.split(PREVIEW_DOWNLOAD_MARK);
  return mode === 'navigate' && destination === 'iframe' && /^(\/|$)/.test(path ?? '-')
    ? new URL(path || (named as string), url)
    : null;
}

/** What makes the browser save `response`, or fail as it does with an error of the server. */
export function asDownload(request: Request, response: Response): Response {
  const asked = downloadUrl(request);
  if (!asked) return response;
  const { body, headers, status } = response;
  const location = headers.get('location');
  if (location !== null && REDIRECTS.has(status)) {
    const [named, path] = request.url.split(PREVIEW_DOWNLOAD_MARK);
    const { origin } = asked;
    // `redirectIntoPreview` has made it whole. Any other address is the browser's, as sent.
    if (location.startsWith(`${origin}/`)) {
      const to = location.slice(origin.length).replace(/#.*/, '');
      headers.set(
        'location',
        path ? named + PREVIEW_DOWNLOAD_MARK + to : to + PREVIEW_DOWNLOAD_MARK,
      );
    }
    return response;
  }
  // The server's file name goes before the link's, even beside `inline`.
  headers.set(
    'content-disposition',
    `attachment;${escapeBytes(headers.get('content-disposition') ?? '').replace(/^[^;=]*(;|$)/, '')}`,
  );
  if (status < 204) return response;
  body?.cancel().catch(() => {});
  return new Response(
    new ReadableStream({
      start: (controller) => controller.error(status),
    }),
    { headers },
  );
}
