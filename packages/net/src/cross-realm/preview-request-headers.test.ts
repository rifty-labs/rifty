import { describe, expect, it } from 'vitest';
import { type PreviewRequestFacts, browserHeaders } from './preview-request-headers.ts';

const SITE = 'https://rifty.example';
const PAGE = `${SITE}/preview/3000/shop/item?id=7`;

/** What the server on port 3000 is told; the rows beside live Node are `preview-requests.spec.ts`. */
const told = (facts: Partial<PreviewRequestFacts>, method = 'GET', sent?: string) => {
  const all = { mode: 'cors', destination: '', ...facts };
  const {
    origin,
    referer,
    'sec-fetch-site': site,
  } = browserHeaders(3000, method, sent, all, '/preview/', SITE);
  return { origin, referer, site };
};

describe('browserHeaders', () => {
  it('names what is asked for, an empty destination too', () => {
    const facts = { mode: 'no-cors', destination: 'image', from: 3000 };
    expect(browserHeaders(3000, 'GET', undefined, facts, '/preview/', SITE)).toEqual({
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'no-cors',
      'sec-fetch-dest': 'image',
    });
    expect(told({ from: 3000 })).toEqual({ site: 'same-origin' });
    expect(
      browserHeaders(3000, 'GET', undefined, { mode: 'cors', destination: '' }, '/preview/', SITE),
    ).toMatchObject({ 'sec-fetch-dest': 'empty' });
  });

  it.each([
    ['an address with the prefix', PAGE, '/shop/item?id=7'],
    ['the page’s address, prefix off', `${SITE}/shop/item?id=7`, '/shop/item?id=7'],
    ['the root without its slash', `${SITE}/preview/3000`, '/'],
    ['another port’s number that begins alike', `${SITE}/preview/30001/a`, '/preview/30001/a'],
  ])('the page’s own server reads the whole referrer: %s', (_, referrer, path) => {
    expect(told({ from: 3000, referrer }).referer).toBe(`http://localhost:3000${path}`);
  });

  it.each([
    [undefined, 'http://localhost:4000/'],
    ['strict-origin-when-cross-origin', 'http://localhost:4000/'],
    ['origin', 'http://localhost:4000/'],
    ['same-origin', undefined],
    ['unsafe-url', 'http://localhost:4000/a?b'],
    ['no-referrer-when-downgrade', 'http://localhost:4000/a?b'],
  ])('another port reads of it what policy %s lets it', (policy, referer) => {
    const referrer = `${SITE}/preview/4000/a?b`;
    expect(told({ from: 4000, referrer, policy })).toEqual({
      origin: 'http://localhost:4000',
      referer,
      site: 'same-site',
    });
  });

  it('`Origin` is the page’s where it writes, asks across or said it itself', () => {
    expect(told({ from: 3000 }, 'HEAD').origin).toBeUndefined();
    expect(told({ from: 3000 }, 'POST').origin).toBe('http://localhost:3000');
    expect(told({ from: 4000, mode: 'no-cors' }).origin).toBeUndefined();
    expect(told({ from: 4000 }).origin).toBe('http://localhost:4000');
    expect(told({ from: 3000, mode: 'navigate' }, 'POST', SITE).origin).toBe(
      'http://localhost:3000',
    );
    expect(told({ from: 3000, mode: 'navigate' }, 'POST', 'null').origin).toBe('null');
    // To the browser the ports are one site, so it does not hide this one itself.
    const form = { mode: 'navigate', policy: 'same-origin' };
    expect(told({ ...form, from: 4000 }, 'POST', SITE).origin).toBe('null');
    expect(told({ ...form, from: 3000 }, 'POST', SITE).origin).toBe('http://localhost:3000');
  });

  it('nobody’s request is not the program’s own: no referrer, no answer of a page, or late', () => {
    const facts = { mode: 'navigate' };
    expect(told({ ...facts, referrer: '' })).toEqual({ site: 'none' });
    expect(told({ ...facts, referrer: `${SITE}/a` })).toEqual({ site: 'none' });
    // `null`: from a page with `no-referrer`; it stays as the browser sent it.
    for (const sent of ['null', SITE])
      expect(told({ ...facts, referrer: '' }, 'POST', sent)).toEqual({ site: 'cross-site' });
  });

  it('nobody’s request says no address of ours: typed, or another site’s', () => {
    expect(told({ mode: 'navigate', referrer: '' })).toEqual({ site: 'none' });
    expect(told({ mode: 'navigate', referrer: `${SITE}/` })).toEqual({ site: 'none' });
    const referrer = 'https://else.example/';
    expect(told({ mode: 'navigate', referrer })).toEqual({ referer: referrer, site: 'cross-site' });
    expect(told({ mode: 'navigate' }, 'POST', 'https://else.example')).toEqual({
      site: 'cross-site',
    });
  });

  // C72: a page names its project's port by the loopback host it writes; Chromium's rows: preview-loopback-requests.spec.ts.
  it.each([
    ['localhost', 'same-site'],
    ['127.0.0.1', 'cross-site'],
    ['[::1]', 'cross-site'],
    ['localhost.', 'cross-site'],
  ])('another host than `localhost` is another site: %s', (host, site) => {
    expect(told({ from: 4000, host })).toEqual({ origin: 'http://localhost:4000', site });
  });

  it('the own port by another host is another origin: it says `Origin` and no more of its referrer', () => {
    expect(told({ from: 3000, host: '127.0.0.1', referrer: PAGE })).toEqual({
      origin: 'http://localhost:3000',
      referer: 'http://localhost:3000/',
      site: 'cross-site',
    });
  });

  it.each(['0.0.0.0', '[::]', '[::ffff:7f00:1]'])(
    'no trustworthy origin is told no `Sec-Fetch-*`: %s',
    (host) => {
      const headers = browserHeaders(
        3000,
        'GET',
        undefined,
        { mode: 'cors', destination: '', from: 4000, host },
        '/preview/',
        SITE,
      );
      expect(Object.keys(headers).filter((name) => name.startsWith('sec-fetch-'))).toEqual([]);
      expect(headers.origin).toBe('http://localhost:4000');
    },
  );

  it('what a style sheet or a module of another port asks for names it, as the browser said', () => {
    const referrer = 'http://localhost:3000/app.css?v=1';
    expect(told({ from: 4000, referrer }).referer).toBe(referrer);
    expect(told({ from: 3000, referrer: 'http://localhost:4000/' }).referer).toBe(
      'http://localhost:4000/',
    );
  });

  it.each(['origin', 'strict-origin'])('`%s` tells no path to the own port either', (policy) => {
    expect(told({ from: 3000, referrer: PAGE, policy }).referer).toBe('http://localhost:3000/');
  });
});
