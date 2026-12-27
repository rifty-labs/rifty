import { PREVIEW_DOWNLOAD_MARK as MARK } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { asDownload, downloadUrl } from '../src/preview-download.ts';

const asked = (
  path = `/preview/5173/a.txt${MARK}/f?q`,
  { mode = 'navigate', destination = 'iframe' } = {},
): Request => {
  const request = new Request('http://x/');
  // A `Request` made by hand is never a navigation, and Node's drops the fragment.
  for (const [key, value] of Object.entries({ mode, destination, url: `http://x${path}` }))
    Object.defineProperty(request, key, { value });
  return request;
};

describe('downloadUrl (ADR-0690)', () => {
  it.each([
    ['a named one', asked(), 'http://x/f?q'],
    ['one without a name', asked(`/f?q${MARK}`), 'http://x/f?q'],
    ['an address without the mark', asked('/f#top'), undefined],
    ['a mark the script never makes', asked(`/f${MARK}%E0%A4`), undefined],
    ['a tab opened at it', asked(undefined, { destination: 'document' }), undefined],
    ['a fetch', asked(undefined, { mode: 'cors', destination: '' }), undefined],
  ])('reads %s', (_, request, url) => {
    expect(downloadUrl(request)?.href).toBe(url);
    const response = new Response('x');
    if (!url) expect(asDownload(request, response)).toBe(response);
  });
});

describe('asDownload (ADR-0690)', () => {
  it.each([
    [undefined, 'attachment;'],
    ['attachment', 'attachment;'],
    ['inline; filename="b.csv"', 'attachment; filename="b.csv"'],
    ["attachment;FileName*=UTF-8''b", "attachment;FileName*=UTF-8''b"],
    ['attachment; filename="\xd1\x84"', 'attachment; filename="%D1%84"'],
    ['filename="b.csv"', 'attachment;filename="b.csv"'],
  ])('keeps what the server says of the file: %s', (sent, header) => {
    const response = new Response('x', { headers: sent ? { 'content-disposition': sent } : {} });
    expect(asDownload(asked(), response).headers.get('content-disposition')).toBe(header);
  });

  it('saves a body as sent, an empty one too', async () => {
    expect(await asDownload(asked(), new Response('body')).text()).toBe('body');
    expect(await asDownload(asked(), new Response(null)).text()).toBe('');
  });

  it.each([204, 205, 206, 304, 404, 500])('fails at %i, and ends its body', async (status) => {
    let ended = false;
    const body = new ReadableStream({
      cancel() {
        ended = true;
      },
    });
    const bare = [204, 205, 304].includes(status);
    const response = asDownload(asked(), new Response(bare ? null : body, { status }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('attachment');
    await expect(response.text()).rejects.toBe(status);
    expect(ended).toBe(!bare);
  });

  it.each([
    [undefined, 'http://x/b?c', `http://x/preview/5173/a.txt${MARK}/b?c`],
    [undefined, 'http://x/b#own', `http://x/preview/5173/a.txt${MARK}/b#own`],
    [`/f${MARK}`, 'http://x/b#own', `/b#own${MARK}`],
    [undefined, 'https://other.test/b#own', 'https://other.test/b#own'],
    [undefined, 'http://[', 'http://['],
  ])('%s goes on at a redirect to %s', (path, location, led) => {
    // The same answer: the browser ends a body nobody reads.
    const response = new Response('moved', { status: 302, headers: { location } });
    expect(asDownload(asked(path), response)).toBe(response);
    expect(response.headers.get('location')).toBe(led);
  });
});
