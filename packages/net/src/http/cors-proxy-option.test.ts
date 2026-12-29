import { describe, expect, it } from 'vitest';
import { corsProxyOption } from './cors-proxy-option.ts';

const option = (value: unknown) => corsProxyOption(value, 'https://play.example/app/');
const origins = ['https://codeload.github.com', 'https://github.com/'];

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
