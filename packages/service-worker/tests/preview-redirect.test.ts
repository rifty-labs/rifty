import { describe, expect, it, vi } from 'vitest';
import { redirectIntoPreview } from '../src/preview-redirect.ts';

/** The page of 5173 shows no prefix; the project listens on 3000 and 80 too. */
const location = async (value: string, status = 302): Promise<string | null> => {
  const response = await redirectIntoPreview(
    new Response(null, { status, headers: { location: value } }),
    'http://localhost:5173/a/b?q',
    async (port) => [80, 3000, 5173].includes(port),
    (port) => (port === 5173 ? 'http://x' : `http://x/preview/${port}`),
  );
  return response.headers.get('location');
};

describe('where a redirect of the project leads in the preview', () => {
  it.each([
    ['http://localhost:5173/x?y=1#z', 'http://x/x?y=1#z'],
    ['http://LOCALHOST:5173', 'http://x/'],
    // An empty hash is not the hash of the page before.
    ['http://localhost:5173/x?#', 'http://x/x?#'],
    ['http://user:word@localhost:3000/x', 'http://x/preview/3000/x'],
    ['http://127.0.0.1:5173/x', 'http://x/x'],
    ['http://[::1]:3000/x', 'http://x/preview/3000/x'],
    ['http://localhost/x', 'http://x/preview/80/x'],
    ['//localhost:3000/x', 'http://x/preview/3000/x'],
    ['/x', 'http://x/x'],
    ['c', 'http://x/a/c'],
    ['?z', 'http://x/a/b?z'],
    // A path of this server, not a host of that name.
    ['http://localhost:5173//other.test/x', 'http://x//other.test/x'],
    // UTF-8 and Latin-1 bytes, each as Chromium asks for it on localhost.
    ['/caf\u00c3\u00a9', 'http://x/caf%C3%A9'],
    ['/caf\u00e9', 'http://x/caf%E9'],
  ])('%s to %s', async (sent, led) => {
    expect(await location(sent)).toBe(led);
  });

  it.each([
    'http://localhost:3999/x',
    'https://localhost:5173/x',
    'ws://localhost:5173/x',
    'http://localhost.other.test:5173/x',
    'http://other.test/x',
    '//other.test/x',
    'http://localhost:99999/x',
    '',
  ])('leaves "%s" alone', async (sent) => {
    expect(await location(sent)).toBe(sent);
  });

  it('only for the statuses a browser follows', async () => {
    for (const status of [301, 302, 303, 307, 308])
      expect(await location('/x', status)).toBe('http://x/x');
    for (const status of [201, 300, 304, 305])
      expect(await location('http://localhost:3000/x', status)).toBe('http://localhost:3000/x');
  });

  it('without `URL.canParse` (Chromium 108)', async () => {
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override canParse = undefined as never;
      },
    );
    try {
      expect(await location('/x')).toBe('http://x/x');
      expect(await location('http://localhost:99999/x')).toBe('http://localhost:99999/x');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
