import { afterEach, describe, expect, it } from 'vitest';
import {
  answeredAddress,
  corsProxyAddress,
  corsProxyHint,
  corsProxyOption,
  installCorsProxy,
} from './cors-proxy.ts';

const PAGE = 'https://play.example/app/';
const option = (value: unknown) => corsProxyOption(value, PAGE);
const origins = ['https://codeload.github.com', 'https://github.com/'];
const install = () =>
  installCorsProxy(JSON.stringify({ corsProxy: option({ url: '/cors', origins }) }));
const address = (url: string, method = 'GET', headers: [string, string][] = []) =>
  corsProxyAddress(new URL(url), method, headers);
const answered = (url: string) =>
  answeredAddress(Object.defineProperty(new Response('x'), 'url', { value: url }));

afterEach(() => installCorsProxy(undefined));

describe('the option', () => {
  it('resolves its address on the page', () => {
    expect(option({ url: '/cors/', origins })).toEqual({
      url: 'https://play.example/cors',
      origins: ['https://codeload.github.com', 'https://github.com'],
    });
  });
  it.each([
    [{ origins }, /corsProxy\.url/],
    [{ url: 'ftp://a.example', origins }, /corsProxy\.url/],
    [{ url: 'https://me:key@a.example', origins }, /corsProxy\.url/],
    [{ url: 'https://a.example/?u=', origins }, /corsProxy\.url/],
    [{ url: '/cors' }, /corsProxy\.origins/],
    [{ url: '/cors', origins: [] }, /corsProxy\.origins/],
    [{ url: '/cors', origins: ['http://github.com'] }, /corsProxy\.origins/],
    [{ url: '/cors', origins: ['https://github.com/a'] }, /corsProxy\.origins/],
    [{ url: '/cors', origins: ['https://*.github.com'] }, /corsProxy\.origins/],
    [{ url: '/cors', origins: ['https://me@github.com'] }, /corsProxy\.origins/],
    [null, /corsProxy\.url/],
  ])('refuses %j', (value, message) => {
    expect(() => option(value)).toThrow(message);
  });
});

describe('a request', () => {
  it('goes direct without a proxy, or to a site not listed', () => {
    expect(address('https://github.com/a')).toBeUndefined();
    install();
    for (const url of [
      'https://api.github.com/a',
      'http://github.com/a',
      'https://github.com:444/a',
      'https://github.com.evil.example/a',
    ])
      expect(address(url), url).toBeUndefined();
  });
  it('to a listed site goes through the proxy, its query with it', () => {
    install();
    expect(address('https://github.com/a/b.git/info/refs?service=git-upload-pack')).toBe(
      'https://play.example/cors/github.com/a/b.git/info/refs?service=git-upload-pack',
    );
    expect(address('https://github.com/a?#part')).toBe('https://play.example/cors/github.com/a?');
    expect(address('https://github.com/a/b.git/git-upload-pack', 'POST')).toMatch(/upload-pack$/);
  });
  it('that is no read, or carries a login, goes straight to its site', () => {
    install();
    for (const [url, method] of [
      ['https://github.com/a', 'POST'],
      ['https://github.com/a', 'DELETE'],
      ['https://github.com/a/b.git/git-receive-pack', 'POST'],
      ['https://github.com/a/b.git/info/refs?service=git-receive-pack', 'GET'],
    ] as const)
      expect(address(url, method), url).toBeUndefined();
    for (const name of ['Authorization', 'proxy-authorization'])
      expect(address('https://github.com/a', 'GET', [[name, 'x']])).toBeUndefined();
    expect(corsProxyHint(new URL('https://github.com/a'))).toMatch(
      /only reads, and takes no login/,
    );
    expect(corsProxyHint(new URL('https://a.example/'))).toMatch(/`corsProxy` option/);
    expect(corsProxyHint(new URL('http://a.example/'))).toBe('');
  });
});

describe('an answer', () => {
  it('is of the site, also behind a redirect, and of none that is not listed', () => {
    install();
    expect(answered('https://play.example/cors/codeload.github.com/a?b')).toBe(
      'https://codeload.github.com/a?b',
    );
    expect(answered('https://elsewhere.example/a')).toBe('https://elsewhere.example/a');
    expect(() => answered('https://play.example/cors/evil.example/a')).toThrow(
      /corsProxy\.redirect.*evil\.example/,
    );
  });
});
