import '../../src/builtins/index.ts';
import { afterAll, expect, it, vi } from 'vitest';
import { installNodeFetch } from '../../src/builtins/fetch/install.ts';
import { riftyProcess } from '../../src/builtins/process.ts';

// h3's proxy over it in Chromium: tests/fixtures/outside-headers/proxies.mjs.
const original = globalThis.fetch;
const sent: unknown[] = [];
globalThis.fetch = async (url, init) => {
  sent.push(init?.headers);
  return Object.defineProperty(new Response(''), 'url', { value: String(url) });
};
installNodeFetch(globalThis as never);
const emitWarning = vi.spyOn(riftyProcess, 'emitWarning').mockImplementation(() => {});
afterAll(() => {
  globalThis.fetch = original;
  emitWarning.mockRestore();
});

it("goes out without a page's headers and says so once a site, a secret without its value", async () => {
  const page = {
    cookie: 'sid=s3cret',
    origin: 'http://localhost:3000',
    'sec-ch-ua-mobile': '?0',
    'sec-fetch-site': 'same-origin',
    'x-own': '1',
  };
  for (const url of ['https://a.test/1', 'https://a.test/2?key=s3cret', 'https://b.test/'])
    await fetch(url, { headers: page });
  await fetch('https://empty.test/', { headers: { cookie: '' } });
  expect(sent.splice(0)).toEqual([[['x-own', '1']], [['x-own', '1']], [['x-own', '1']], []]);
  const told = emitWarning.mock.calls.map(([message]) => String(message));
  expect(
    told.map((text) => text.match(/^fetch: the '(.+?)' headers are not sent to (\S+): /)?.slice(1)),
  ).toEqual([
    ['cookie, origin, sec-fetch-site', 'https://a.test'],
    ['cookie, origin, sec-fetch-site', 'https://b.test'],
  ]);
  expect(told.join()).not.toContain('s3cret');
});

it.each(['expect', 'te', 'proxy-authorization', 'set-cookie'])('refuses %s', async (name) => {
  await expect(fetch('https://a.test/', { headers: { [name]: '1' } })).rejects.toThrow(
    `Not implemented: fetch.requestHeaders (${name})`,
  );
  expect(sent).toEqual([]);
});
