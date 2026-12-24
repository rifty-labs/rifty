import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { smokeLanding } from './smoke-landing';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SHELL = '<!doctype html><html data-rifty-static-shell></html>';

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  server = undefined;
});

/**
 * A real landing origin that answers `status` to its first `failing` shell requests, each shell
 * response `delayMs` late; `robots: null` sends no x-robots-tag.
 */
async function deploy(
  failing: number,
  status = 500,
  robots: string | null = 'noindex, nofollow',
  delayMs = 0,
) {
  let shells = 0;
  server = createServer((req, res) => {
    if (req.url === '/og-image.png') {
      res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
      return;
    }
    shells += 1;
    // A failing answer carries the shell too: its status alone decides.
    const code = shells <= failing ? status : 200;
    const headers = code === 200 && robots ? { 'x-robots-tag': robots } : {};
    setTimeout(() => {
      res.writeHead(code, { 'content-type': 'text/html', ...headers }).end(SHELL);
    }, delayMs);
  });
  await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
  return { url, shells: () => shells };
}

describe('landing deploy smoke (#986)', () => {
  it('waits through a fresh alias’s 500s for its first 200, then asserts', async () => {
    const site = await deploy(3);
    await smokeLanding(site.url, 'preview', { limitMs: 60_000, pollMs: 10 });
    expect(site.shells()).toBe(4);
  });

  it('is red when the page never serves within the limit, naming the last status', async () => {
    const site = await deploy(Number.POSITIVE_INFINITY);
    await expect(smokeLanding(site.url, 'preview', { limitMs: 200, pollMs: 10 })).rejects.toThrow(
      // Ends `status=500`, or adds the request still pending at the limit: either names it.
      /served no 200 in 200 ms: status=500/,
    );
  });

  it('does not wait out a served page that fails the assertions', async () => {
    const site = await deploy(0, 500, 'none');
    await expect(
      smokeLanding(site.url, 'preview', { limitMs: 60_000, pollMs: 10 }),
    ).rejects.toThrow('landing preview smoke failed: status=200 robots=none');
    expect(site.shells()).toBe(1);
  });

  it('is red at the limit while a request is still pending', async () => {
    const site = await deploy(0, 500, 'noindex, nofollow', 1_000);
    await expect(smokeLanding(site.url, 'preview', { limitMs: 100, pollMs: 10 })).rejects.toThrow(
      /served no 200 in 100 ms: no answer, then a request pending at the limit$/,
    );
  });

  it('production: the shell with no robots header and its image are green', async () => {
    const site = await deploy(0, 500, null);
    await smokeLanding(site.url, 'production', { limitMs: 60_000, pollMs: 10 });
    expect(site.shells()).toBe(1);
  });

  it('production does not wait: its first non-200 is red', async () => {
    const site = await deploy(1, 500, null);
    await expect(
      smokeLanding(site.url, 'production', { limitMs: 60_000, pollMs: 10 }),
    ).rejects.toThrow('landing production smoke failed: status=500 robots=null');
    expect(site.shells()).toBe(1);
  });

  it('production: a robots header is red', async () => {
    const site = await deploy(0);
    await expect(
      smokeLanding(site.url, 'production', { limitMs: 60_000, pollMs: 10 }),
    ).rejects.toThrow('landing production smoke failed: status=200 robots=noindex, nofollow');
  });
});
