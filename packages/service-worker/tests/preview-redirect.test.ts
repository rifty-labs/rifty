import { describe, expect, it, vi } from 'vitest';
import { askedRedirect, redirectIntoPreview } from '../src/preview-redirect.ts';

/** The page of 5173 shows no prefix; the project listens on 3000, with TLS, and 80 too. */
const location = async (value: string, status = 302): Promise<string | null> => {
  const response = await redirectIntoPreview(
    new Response(null, { status, headers: { location: value } }),
    'http://localhost:5173/a/b?q',
    async (port, tls) => (tls ? [3000] : [80, 3000, 5173]).includes(port),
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
    ['https://localhost:3000/x?y', 'http://x/preview/3000/x?y'],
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

describe('what a page asks for with its own navigation to a localhost address', () => {
  const asked = (url: string, path = '/') => {
    const answer = askedRedirect(new URL(url, 'http://x/preview/5173/'), path);
    return answer && [answer.status, answer.headers.get('location')];
  };
  const to = (target: string) => `?rifty-localhost=${encodeURIComponent(target)}`;

  it('a redirect there that keeps the method and the body', () => {
    expect(asked(to('http://localhost:3000/a?b=1&c#d'))).toEqual([
      307,
      'http://localhost:3000/a?b=1&c#d',
    ]);
    expect(asked(to('https://localhost:3000/'))).toEqual([307, 'https://localhost:3000/']);
  });

  it.each([
    to('http://other.test/'),
    to('http://localhost.other.test/'),
    to('javascript:alert(1)'),
    '?rifty-localhost=%E0%A4%A',
    '?rifty-localhost=',
    '?q&rifty-localhost=http://localhost:3000/',
  ])("%s is the program's own", (url) => {
    expect(asked(url)).toBeNull();
  });

  it('nor on another path', () => {
    expect(asked(to('http://localhost:3000/'), '/x')).toBeNull();
  });
});
