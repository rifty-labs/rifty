import { installCorsProxy } from '@riftydev/io';
import { afterAll, expect, it, vi } from 'vitest';
import { fetchHttp, installHttpRegistry } from './registry-route.ts';

const asked: [url: string, init: RequestInit][] = [];
vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
  asked.push([String(url), init]);
  return new Response('x');
});
afterAll(() => {
  vi.unstubAllGlobals();
  installCorsProxy(undefined);
});

it('gives neither the registry nor the proxy the page: no credentials, no referrer', async () => {
  const routes = JSON.stringify({
    // Its own address too: a host may name the registry itself.
    origin: 'https://registry.test',
    base: 'https://registry.test',
    corsProxy: { url: 'https://proxy.test/p', origins: ['https://site.test'] },
  });
  installHttpRegistry(routes);
  installCorsProxy(routes);
  for (const url of ['https://registry.test/a', 'https://site.test/a', 'https://other.test/a'])
    await fetchHttp(url, { method: 'GET', headers: [['Host', new URL(url).host]] });
  const page = { credentials: 'omit', referrerPolicy: 'no-referrer', headers: [] };
  expect(asked).toMatchObject([
    ['https://registry.test/a', page],
    ['https://proxy.test/p/site.test/a', page],
    ['https://other.test/a', { headers: [['Host', 'other.test']] }],
  ]);
  expect(asked[2]?.[1].referrerPolicy).toBeUndefined();
});
