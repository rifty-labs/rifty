import { PREVIEW_DOWNLOAD_MARK } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { asDownload, isDownload } from '../src/preview-download.ts';

const asked = (
  hash = `${PREVIEW_DOWNLOAD_MARK}a.txt`,
  { mode = 'navigate', destination = 'iframe' } = {},
): Request => {
  const request = new Request('http://x/preview/5173/f');
  // A `Request` made by hand is never a navigation, and Node's drops the fragment.
  for (const [key, value] of Object.entries({ mode, destination, url: `${request.url}${hash}` }))
    Object.defineProperty(request, key, { value });
  return request;
};
const named = (name: string, sent?: string): string | null =>
  asDownload(
    asked(PREVIEW_DOWNLOAD_MARK + encodeURIComponent(name)),
    new Response('x', { headers: sent === undefined ? {} : { 'content-disposition': sent } }),
  ).headers.get('content-disposition');

describe('asDownload (ADR-0690)', () => {
  it.each([
    ['a.txt', undefined, "attachment; filename*=UTF-8''a.txt"],
    ['', undefined, 'attachment'],
    ["it's (1)* ф.txt", undefined, "attachment; filename*=UTF-8''it%27s%20(1)*%20%D1%84.txt"],
    ['a.txt', 'attachment', "attachment; filename*=UTF-8''a.txt"],
    ['a.txt', 'inline; filename="b.csv"', 'attachment; filename="b.csv"'],
    ['a.txt', "attachment;FileName*=UTF-8''b", "attachment;FileName*=UTF-8''b"],
    ['a.txt', 'attachment; size=1', "attachment; size=1; filename*=UTF-8''a.txt"],
  ])('names it: link "%s", server %s', (name, sent, header) => {
    expect(named(name, sent)).toBe(header);
  });

  it.each([
    ['an address without the mark', asked('#top')],
    ['a mark the script never makes', asked(`${PREVIEW_DOWNLOAD_MARK}%E0%A4`)],
    ['a tab opened at it', asked(undefined, { destination: 'document' })],
    ['a fetch', asked(undefined, { mode: 'cors', destination: '' })],
  ])('leaves %s alone', (_, request) => {
    const response = new Response('x');
    expect(isDownload(request)).toBe(false);
    expect(asDownload(request, response)).toBe(response);
  });

  it('saves a body as sent, an empty one too', async () => {
    const body = new Response('body').body;
    expect(await asDownload(asked(), new Response(body, { status: 206 })).text()).toBe('body');
    expect(await asDownload(asked(), new Response(null)).text()).toBe('');
  });

  it.each([204, 205, 304, 404, 500])('fails at %i, and ends its body', async (status) => {
    let ended = false;
    const body = new ReadableStream({
      cancel() {
        ended = true;
      },
    });
    const response = asDownload(asked(), new Response(status < 400 ? null : body, { status }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('a.txt');
    await expect(response.text()).rejects.toThrow(`the server answered ${status}`);
    expect(ended).toBe(status >= 400);
  });

  it.each([
    ['/b', '/b'],
    ['/b#own', `/b${PREVIEW_DOWNLOAD_MARK}a.txt`],
    ['https://other.test/b#', `https://other.test/b${PREVIEW_DOWNLOAD_MARK}a.txt`],
  ])('goes on at a redirect to %s', (location, led) => {
    const response = asDownload(
      asked(),
      new Response(null, { status: 302, headers: { location } }),
    );
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(led);
  });
});
