import { installCorsProxy } from '@riftydev/io/internal/primitives';
import { afterEach, expect, it } from 'vitest';
import { installNodeFetch } from './fetch/install.ts';

afterEach(() => installCorsProxy(undefined));

// The origin of a `blob:` URL is the page's own, which a host may have listed for its proxy.
it.each(['blob:https://play.example/3f1c', 'data:,hi'])(
  '%s is asked of the browser, not of the host’s CORS proxy',
  async (url) => {
    installCorsProxy(
      JSON.stringify({
        corsProxy: { url: 'https://play.example/cors', origins: ['https://play.example'] },
      }),
    );
    const asked: string[] = [];
    // The browser's own `fetch`: the boundary.
    const target = {
      fetch: async (input: RequestInfo | URL) => {
        asked.push(String(input));
        return Object.defineProperty(new Response('hi'), 'url', { value: String(input) });
      },
    };
    installNodeFetch(target as never);
    const answer = await target.fetch(url);
    expect([asked, answer.url, await answer.text()]).toEqual([[url], url, 'hi']);
  },
);
